/**
 * The media service: the only module the rest of the API talks to.
 *
 * An upload is an R2 multipart upload from its first byte: each part the browser
 * sends is relayed into the bucket as it arrives, and completion assembles the
 * object. Nothing is staged under a media directory on this host, so the API
 * needs no writable data volume. Once the object exists, a scratch copy is read
 * by ffprobe — which decides what the file really is, never the extension or the
 * client's `content-type` — and the row is marked ready with real dimensions.
 * The scratch copy is deleted immediately; the bucket stays the only copy.
 *
 * Publishing hands a platform the uploaded file itself whenever the shared planner
 * says it qualifies, which is the normal case: the browser prepared it. Only a file
 * that still needs a conversion is rendered here, once per result, and cached in
 * `media_renders` so destinations that need the same file share it.
 *
 * Nothing here holds a whole video in memory: a part is the bounded Buffer the
 * route already received, and everything else streams.
 */

import { rm, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { randomUUID } from 'node:crypto';
import { and, desc, eq, inArray, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  planMedia,
  profileKey,
  serverSupport,
  type MediaAssetDTO,
  type MediaFacts,
  type MediaLimitsDTO,
  type PlatformKey,
  type PostTypeKey,
  type ServerRenderLimits,
  type UploadSessionDTO,
} from '@kinsopa/shared';
import { db } from '../db/client.js';
import { env } from '../env.js';
import { mediaAssets, mediaRenders } from '../db/schema.js';
import { ApiError, badRequest, conflict, notFound } from '../lib/errors.js';
import {
  describeUpload,
  diagnosticEvent,
  r2Cleanup,
  safeExtension,
  setPhase,
} from '../media/diagnostics.js';
import { createScratchDir, extensionForMime } from '../media/paths.js';
import {
  assertProbeMatchesDeclaration,
  probeMedia,
  type ProbeDetails,
  type ProbeResult,
} from '../media/probe.js';
import { renderImage, renderVideo } from '../media/process.js';
import { classifyR2Error, isPermanentR2Error } from '../media/r2-errors.js';
import { mediaPublicUrl, partUploadUrl, requirePartToken } from '../media/sign.js';
import {
  countClassA,
  countClassB,
  mediaStore,
  originalObjectKey,
  publishingMediaStore,
  renderObjectKey,
  type MultipartPart,
} from '../media/storage.js';
import { assetInUse, assetReferenced, releaseAssets } from '../publish/asset-retention.js';
import {
  deleteQueuedObjects,
  holdObjectForJob,
  queueAssetObjects,
  tempObjectUsable,
  type QueuedObject,
} from '../publish/media-lifecycle.js';

const MB = 1024 * 1024;
/** How long a browser may keep uploading the parts of one session. */
const UPLOAD_SESSION_HOURS = 6;
/** Abandoned uploads are swept after a day. */
const ABANDONED_UPLOAD_HOURS = 24;
/** Assets one sweep removes at most, so a backlog cannot stall publishing. */
const SWEEP_BATCH = 50;
const MAX_PARTS = 4096;
const DEFAULT_LIST_LIMIT = 40;

export type MediaAssetRow = typeof mediaAssets.$inferSelect;
export type MediaRenderRow = typeof mediaRenders.$inferSelect;

export type MediaKind = 'image' | 'video';

/**
 * S3 and R2 reject a multipart part smaller than 5 MB, except the last one. The
 * configured part size is raised to that floor so a small UPLOAD_PART_MB cannot
 * produce an upload that fails only at completion.
 */
const MIN_MULTIPART_PART_MB = 5;

/** Bytes per upload part, from UPLOAD_PART_MB. */
export function partSizeBytes(): number {
  return Math.max(env.UPLOAD_PART_MB, MIN_MULTIPART_PART_MB) * MB;
}

export function maxUploadBytes(): number {
  return env.MAX_UPLOAD_MB * MB;
}

export const serverRenderLimits = (): ServerRenderLimits => ({
  maxBytes: env.SERVER_RENDER_MAX_MB * MB,
  maxDurationSec: env.SERVER_RENDER_MAX_SECONDS,
  maxEdge: env.SERVER_RENDER_MAX_EDGE,
});

/** What the browser needs to know before it prepares a file. */
export function mediaLimits(): MediaLimitsDTO {
  return { maxUploadBytes: maxUploadBytes(), serverRender: serverRenderLimits() };
}

export interface RenderedAsset {
  /** The object key in the media store. */
  key: string;
  url: string;
  mime: string;
  width: number | null;
  height: number | null;
  durationSec: number | null;
  sizeBytes: number;
  /** `original` when the upload itself is published. */
  profile: string;
}

function formatBytes(bytes: number): string {
  if (bytes >= MB) {
    const value = bytes / MB;
    return `${Number.isInteger(value) ? value : value.toFixed(1)} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function kindOf(value: string): MediaKind {
  return value === 'video' ? 'video' : 'image';
}

/** A display name only: no path separators, no control characters, bounded. */
function sanitizeFileName(fileName: string): string {
  const base = path.basename(fileName).replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return (base.length > 0 ? base : 'upload').slice(0, 255);
}

function partCountFor(sizeBytes: number, partSize: number): number {
  return Math.max(1, Math.ceil(sizeBytes / partSize));
}

/** Puts a stored upload's details on the diagnostic lines of this request. */
function describeStoredUpload(row: MediaAssetRow): void {
  describeUpload({
    workspaceId: row.workspaceId,
    bucket: env.R2_BUCKET_NAME,
    objectKey: row.storageKey,
    sizeBytes: row.sizeBytes,
    mimeType: row.mime,
    fileExtension: safeExtension(row.fileName),
  });
}

async function loadAsset(assetId: string): Promise<MediaAssetRow> {
  const rows = await db.select().from(mediaAssets).where(eq(mediaAssets.id, assetId)).limit(1);
  const row = rows[0];
  if (!row) throw notFound('That media file is not available.');
  return row;
}

function signedPreviewUrl(assetId: string, variant: string): string | null {
  try {
    return mediaPublicUrl({ assetId, variant });
  } catch {
    // Signing is not configured: the asset still lists, without a preview link.
    return null;
  }
}

export function toAssetDTO(row: MediaAssetRow): MediaAssetDTO {
  return {
    id: row.id,
    kind: kindOf(row.kind),
    mimeType: row.mime,
    fileName: row.fileName,
    sizeBytes: row.sizeBytes,
    width: row.width ?? null,
    height: row.height ?? null,
    durationSec: row.durationSec ?? null,
    videoCodec: row.videoCodec ?? null,
    audioCodec: row.audioCodec ?? null,
    status: row.status,
    errorMessage: row.errorMessage ?? null,
    previewUrl: row.status === 'ready' ? signedPreviewUrl(row.id, 'original') : null,
    createdAt: row.createdAt.toISOString(),
  };
}

/** The planner's view of a stored file: everything ffprobe found in it. */
export function factsOfAsset(row: MediaAssetRow): MediaFacts {
  const { probe } = (row.metadata ?? {}) as { probe?: ProbeDetails };
  return {
    kind: kindOf(row.kind),
    mimeType: row.mime,
    sizeBytes: row.sizeBytes,
    width: row.width,
    height: row.height,
    durationSec: row.durationSec,
    videoCodec: row.videoCodec,
    audioCodec: row.audioCodec,
    ...(probe ?? {}),
  };
}

/** The columns a probe fills, and the details that go into `metadata.probe`. */
function probedColumns(probe: ProbeResult) {
  return {
    kind: probe.kind,
    mime: probe.mimeType,
    width: probe.width,
    height: probe.height,
    durationSec: probe.durationSec,
    videoCodec: probe.videoCodec,
    audioCodec: probe.audioCodec,
    updatedAt: new Date(),
    // A finished upload's id and part list are no longer needed.
    metadata: sql`(coalesce(${mediaAssets.metadata}, '{}'::jsonb) - 'uploadId' - 'parts' - 'assembled') || ${JSON.stringify({ probe: probe.details })}::jsonb`,
  };
}

/** The multipart upload behind an asset, kept on the row so a retry can resume it. */
interface UploadState {
  uploadId: string;
  parts: Record<string, { etag: string; size: number }>;
  /** The parts have been joined: only the verification is left. */
  assembled: boolean;
}

function uploadStateOf(row: { metadata: unknown }): UploadState {
  const metadata = (row.metadata ?? {}) as {
    uploadId?: unknown;
    parts?: unknown;
    assembled?: unknown;
  };
  return {
    uploadId: typeof metadata.uploadId === 'string' ? metadata.uploadId : '',
    parts:
      metadata.parts && typeof metadata.parts === 'object'
        ? (metadata.parts as Record<string, { etag: string; size: number }>)
        : {},
    assembled: metadata.assembled === true,
  };
}

/** One signed link per part, valid as long as the session itself. */
function uploadSession(
  row: { id: string; createdAt: Date },
  partSize: number,
  parts: number[],
): UploadSessionDTO {
  const expiresAt = row.createdAt.getTime() + UPLOAD_SESSION_HOURS * 60 * 60 * 1000;
  const ttlSeconds = Math.floor((expiresAt - Date.now()) / 1000);
  return {
    assetId: row.id,
    partSize,
    parts: parts.map((part) => ({
      index: part,
      url: partUploadUrl({ assetId: row.id, part, ttlSeconds }),
    })),
    expiresAt: new Date(expiresAt).toISOString(),
  };
}

/**
 * The rest of an interrupted upload: links for the parts that have not arrived.
 * An empty list means only the completion is missing.
 */
export async function resumeUploadSession(
  workspaceId: string,
  assetId: string,
): Promise<UploadSessionDTO> {
  const row = await getAssetRow(workspaceId, assetId);
  const age = Date.now() - row.createdAt.getTime();
  const state = uploadStateOf(row);
  if (row.status === 'ready') return uploadSession(row, partSizeBytes(), []);
  if (row.status !== 'uploading' || !state.uploadId || age > UPLOAD_SESSION_HOURS * 3_600_000) {
    throw badRequest('That upload expired. Start a new upload.');
  }
  const partSize = partSizeBytes();
  const all = Array.from({ length: partCountFor(row.sizeBytes, partSize) }, (_, i) => i + 1);
  return uploadSession(
    row,
    partSize,
    state.assembled ? [] : all.filter((part) => !state.parts[String(part)]),
  );
}

/**
 * Starts a resumable upload: one row in `uploading`, one R2 multipart upload, and
 * one signed URL per part. The browser slices the file itself and every part is
 * relayed straight into the bucket, so no staging file is written on this host.
 */
export async function createUploadSession(input: {
  workspaceId: string;
  userId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  kind: MediaKind;
  /** The id the route already logs this upload under. */
  assetId?: string;
}): Promise<UploadSessionDTO> {
  if (!Number.isFinite(input.sizeBytes) || input.sizeBytes <= 0) {
    throw badRequest('That file is empty.');
  }
  const limit = maxUploadBytes();
  if (input.sizeBytes > limit) {
    throw badRequest(
      `That file is ${formatBytes(input.sizeBytes)}; the limit is ${env.MAX_UPLOAD_MB} MB.`,
    );
  }

  const mime = input.mimeType.trim().toLowerCase();
  if (input.kind === 'image' && !mime.startsWith('image/')) {
    throw badRequest('That file is not an image.');
  }
  if (input.kind === 'video' && !mime.startsWith('video/')) {
    throw badRequest('That file is not a video.');
  }

  const partSize = partSizeBytes();
  const partCount = partCountFor(input.sizeBytes, partSize);
  if (partCount > MAX_PARTS) {
    throw badRequest(`That file needs ${partCount} parts; the most we accept is ${MAX_PARTS}.`);
  }

  const assetId = input.assetId ?? randomUUID();
  const storageKey = originalObjectKey(input.workspaceId, assetId);
  describeUpload({
    workspaceId: input.workspaceId,
    bucket: env.R2_BUCKET_NAME,
    objectKey: storageKey,
    sizeBytes: input.sizeBytes,
    mimeType: mime,
    fileExtension: safeExtension(input.fileName),
  });
  diagnosticEvent('upload.validation_completed', { partSize, partCount });
  setPhase('upload');
  // No bucket, no upload: this throws a 503 naming the missing R2 variables
  // instead of keeping the parts on this host's disk.
  const store = mediaStore();
  const uploadId = await store.createMultipartUpload({ key: storageKey, mime });

  try {
    await db.insert(mediaAssets).values({
      id: assetId,
      workspaceId: input.workspaceId,
      userId: input.userId,
      kind: input.kind,
      fileName: sanitizeFileName(input.fileName),
      mime,
      sizeBytes: input.sizeBytes,
      storageKey,
      status: 'uploading',
      metadata: { partSize, partCount, declaredMime: mime, uploadId, parts: {} },
    });
  } catch (error) {
    // The row is what resumes the upload; without it the multipart upload cannot
    // be completed, so its parts are abandoned rather than left in the bucket.
    await r2Cleanup(() => store.abortMultipartUpload({ key: storageKey, uploadId }));
    throw error;
  }

  return uploadSession(
    { id: assetId, createdAt: new Date() },
    partSize,
    Array.from({ length: partCount }, (_, index) => index + 1),
  );
}

/**
 * Stores one part. The signed token is the credential, so no session is needed:
 * it names the asset, the part number and when it stops being accepted.
 */
export async function appendPart(input: { token: string; body: Buffer }): Promise<void> {
  const claims = requirePartToken(input.token);
  const row = await loadAsset(claims.assetId);
  describeStoredUpload(row);
  if (row.status === 'ready') return; // A retried part after completion is harmless.
  if (row.status !== 'uploading') {
    throw badRequest('That upload is no longer accepting parts. Start a new upload.');
  }

  const partSize = partSizeBytes();
  const partCount = partCountFor(row.sizeBytes, partSize);
  if (claims.part > partCount) {
    throw badRequest(`Part ${claims.part} is not part of this upload.`);
  }
  if (input.body.length === 0) {
    throw badRequest('That part was empty.');
  }
  if (input.body.length > partSize) {
    throw badRequest(`Each part must be ${formatBytes(partSize)} or less.`);
  }
  if (claims.part < partCount && input.body.length !== partSize) {
    throw badRequest(
      `Part ${claims.part} is ${formatBytes(input.body.length)}; every part except the last must be ${formatBytes(partSize)}.`,
    );
  }

  const state = uploadStateOf(row);
  if (!state.uploadId) throw badRequest('That upload expired. Start a new upload.');
  // A retried PUT of a part that is already stored is not an error.
  const stored = state.parts[String(claims.part)];
  if (stored && stored.size === input.body.length) return;

  const etag = await mediaStore().uploadPart({
    key: row.storageKey,
    uploadId: state.uploadId,
    partNumber: claims.part,
    body: input.body,
  });
  countClassA(input.body.length);

  // Written with jsonb_set rather than a read-modify-write: parts can arrive
  // concurrently, and a lost ETag would make the upload impossible to complete.
  await db
    .update(mediaAssets)
    .set({
      metadata: sql`jsonb_set(coalesce(${mediaAssets.metadata}, '{}'::jsonb), array['parts', ${String(claims.part)}], ${JSON.stringify({ etag, size: input.body.length })}::jsonb, true)`,
      updatedAt: new Date(),
    })
    .where(eq(mediaAssets.id, row.id));
}

/**
 * Completes the multipart upload, then asks ffprobe what the file actually is.
 * The real MIME type, dimensions, duration and codecs replace what the client
 * claimed. A size that differs from the declared size — by even one byte — is
 * refused, and the object is removed so nothing broken stays in the bucket.
 *
 * Only a verdict about the file ends the upload. When the bucket merely does not
 * answer, the row stays as it is and the same call can be made again: it continues
 * with whatever is left, without another byte from the browser.
 */
export async function completeUpload(input: {
  workspaceId: string;
  assetId: string;
}): Promise<MediaAssetDTO> {
  const row = await getAssetRow(input.workspaceId, input.assetId);
  describeStoredUpload(row);
  if (row.status === 'ready') return toAssetDTO(row);
  if (row.status === 'failed') {
    throw badRequest(
      row.errorMessage ?? 'That upload failed. Upload the file again to retry it.',
    );
  }

  const store = mediaStore();
  const partSize = partSizeBytes();
  const partCount = partCountFor(row.sizeBytes, partSize);
  const state = uploadStateOf(row);
  if (!state.uploadId) throw badRequest('That upload expired. Start a new upload.');

  // Missing parts leave the session resumable; nothing is marked failed yet.
  const parts: MultipartPart[] = [];
  for (let part = 1; part <= partCount; part += 1) {
    const stored = state.parts[String(part)];
    if (!stored) throw badRequest(`Part ${part} of that upload has not arrived yet.`);
    parts.push({ partNumber: part, etag: stored.etag });
  }

  let assembled = state.assembled;
  /** An earlier call may have joined the parts without living to record it. */
  let assumed = false;
  try {
    if (!assembled) {
      try {
        await store.completeMultipartUpload({
          key: row.storageKey,
          uploadId: state.uploadId,
          parts,
        });
        countClassA(row.sizeBytes);
      } catch (error) {
        if (classifyR2Error(error) !== 'not_found') throw error;
        assumed = true;
      }
      assembled = true;
      await db
        .update(mediaAssets)
        .set({
          metadata: sql`coalesce(${mediaAssets.metadata}, '{}'::jsonb) || '{"assembled": true}'::jsonb`,
          updatedAt: new Date(),
        })
        .where(eq(mediaAssets.id, row.id));
    }

    // ffprobe reads a file, so the object is fetched into scratch space. The
    // bucket stays the only copy: the row says "ready" only once these bytes
    // have been read, and the scratch directory is removed either way.
    const scratch = await createScratchDir('upload-');
    try {
      const filePath = path.join(scratch, 'original');
      const found = await store.downloadToFile(row.storageKey, filePath);
      if (!found) {
        if (assumed) throw badRequest('That upload expired. Upload the file again.');
        throw new ApiError(
          503,
          'media_storage_unavailable',
          'That file could not be read back from storage. Try again in a moment.',
        );
      }
      countClassB();
      setPhase('verification');

      const info = await stat(filePath);
      if (info.size !== row.sizeBytes) {
        throw badRequest(
          `That upload is ${info.size.toLocaleString('en-US')} bytes, but the file is ${row.sizeBytes.toLocaleString('en-US')} bytes. Upload it again.`,
        );
      }

      const probe = assertProbeMatchesDeclaration(await probeMedia(filePath), row.mime);

      const updated = await db
        .update(mediaAssets)
        .set({ ...probedColumns(probe), status: 'ready', errorMessage: null })
        .where(eq(mediaAssets.id, row.id))
        .returning();

      const ready = updated[0];
      if (!ready) throw new ApiError(500, 'internal_error', 'Something went wrong.');
      return toAssetDTO(ready);
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  } catch (error) {
    const final =
      error instanceof ApiError ? error.statusCode < 500 : isPermanentR2Error(error);
    if (!final) {
      throw error instanceof ApiError
        ? error
        : new ApiError(
            503,
            'media_storage_unavailable',
            'Storage did not answer while checking that file. Try again in a moment.',
            undefined,
            { cause: error },
          );
    }
    const message =
      error instanceof ApiError ? error.message : 'That file could not be read. Try another file.';
    await db
      .update(mediaAssets)
      .set({
        status: 'failed',
        errorMessage: message,
        updatedAt: new Date(),
      })
      .where(eq(mediaAssets.id, row.id));
    // Nothing here can be retried: the assembled object, or the half-finished
    // upload with its parts, goes away instead of sitting in the bucket. If that
    // fails too, the failed row is what the sweep finds it by.
    await r2Cleanup(() =>
      assembled
        ? store.deleteObject(row.storageKey)
        : store.abortMultipartUpload({ key: row.storageKey, uploadId: state.uploadId }),
    );
    throw error instanceof ApiError
      ? error
      : new ApiError(422, 'media_processing_failed', message, undefined, { cause: error });
  }
}

export async function listAssets(
  workspaceId: string,
  limit = DEFAULT_LIST_LIMIT,
): Promise<MediaAssetDTO[]> {
  const take = Math.min(Math.max(Math.floor(limit), 1), 100);
  const rows = await db
    .select()
    .from(mediaAssets)
    .where(eq(mediaAssets.workspaceId, workspaceId))
    .orderBy(desc(mediaAssets.createdAt))
    .limit(take);
  return rows.map(toAssetDTO);
}

/** One asset, scoped to a workspace: another workspace's id is a 404. */
export async function getAssetRow(
  workspaceId: string,
  assetId: string,
): Promise<MediaAssetRow> {
  const rows = await db
    .select()
    .from(mediaAssets)
    .where(and(eq(mediaAssets.id, assetId), eq(mediaAssets.workspaceId, workspaceId)))
    .limit(1);
  const row = rows[0];
  if (!row) throw notFound('Media not found.');
  return row;
}

/**
 * Gives up an upload that never became a file. False when the bucket did not take
 * the abort, in which case the row must stay so the sweep can ask again.
 */
async function discardUpload(row: MediaAssetRow): Promise<boolean> {
  const state = uploadStateOf(row);
  try {
    if (state.uploadId && !state.assembled) {
      await mediaStore().abortMultipartUpload({ key: row.storageKey, uploadId: state.uploadId });
    }
  } catch {
    return false;
  }
  await removeAssetRow(row);
  return true;
}

/** Removes the row and queues its stored files in one step, then deletes them. */
async function removeAssetRow(row: MediaAssetRow): Promise<void> {
  const objects = await db.transaction(async (tx): Promise<QueuedObject[]> => {
    const queued = await queueAssetObjects(tx, row);
    await tx.delete(mediaAssets).where(eq(mediaAssets.id, row.id));
    return queued;
  });
  await deleteQueuedObjects(objects);
}

/**
 * Deletes an upload on request: a cancelled publish, or a file nobody wants. One
 * that a draft, a scheduled post or a running job still points at is refused.
 */
export async function deleteAsset(workspaceId: string, assetId: string): Promise<void> {
  const row = await getAssetRow(workspaceId, assetId);
  if (row.status !== 'ready') {
    // An abort the bucket refused is picked up again by the sweep.
    await discardUpload(row);
    return;
  }
  if ((await releaseAssets([assetId])) === 0) {
    throw conflict('A post that has not been published yet uses this file.');
  }
}

/** The stored object behind one asset: the original, or one of its renders. */
async function mediaObjectFor(
  assetId: string,
  variant: string,
): Promise<{ key: string; mime: string; sizeBytes: number }> {
  if (variant === 'original') {
    const row = await loadAsset(assetId);
    if (row.status !== 'ready') throw notFound('That media file is not available.');
    return { key: row.storageKey, mime: row.mime, sizeBytes: row.sizeBytes };
  }

  const rows = await db
    .select()
    .from(mediaRenders)
    .where(and(eq(mediaRenders.assetId, assetId), eq(mediaRenders.profile, variant)))
    .limit(1);
  const render = rows[0];
  if (!render) throw notFound('That media file is not available.');
  return { key: render.storageKey, mime: render.mime, sizeBytes: render.sizeBytes };
}

/**
 * The bytes behind a signed link, streamed out of the store. `variant` is
 * `original` or a render profile key; anything else is a 404, so a guessed
 * profile cannot probe the store.
 */
export async function mediaStreamFor(
  assetId: string,
  variant: string,
): Promise<{ stream: Readable; mime: string; sizeBytes: number }> {
  const object = await mediaObjectFor(assetId, variant);
  const stream = await mediaStore().getStream(object.key);
  if (!stream) throw notFound('That media file is not available.');
  countClassB();
  return { stream, mime: object.mime, sizeBytes: object.sizeBytes };
}

/**
 * The link a platform downloads. With R2 the object is served by Cloudflare under
 * a presigned URL that lives for `MEDIA_SIGNED_URL_TTL_SECONDS` — six hours by
 * default, because a provider may fetch a video long after the publish call
 * returned. There is no local stand-in: a server without a bucket reports that
 * publishing cannot run, rather than handing out a link to its own disk.
 */
async function publishUrlFor(input: { key: string }): Promise<string> {
  return publishingMediaStore().presignGet(input.key, env.MEDIA_SIGNED_URL_TTL_SECONDS);
}

/**
 * Files uploaded before the planner existed were stored without stream details, and
 * with a phone video's width and height the wrong way round. They are read once
 * more, when they are first needed.
 */
async function withDetails(row: MediaAssetRow): Promise<MediaAssetRow> {
  if ((row.metadata as { probe?: unknown } | null)?.probe) return row;
  const scratch = await createScratchDir('probe-');
  try {
    const filePath = path.join(scratch, 'original');
    if (!(await mediaStore().downloadToFile(row.storageKey, filePath))) {
      throw notFound('That file is no longer stored. Upload it again.');
    }
    countClassB();
    const [updated] = await db
      .update(mediaAssets)
      .set(probedColumns(await probeMedia(filePath)))
      .where(eq(mediaAssets.id, row.id))
      .returning();
    return updated ?? row;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/**
 * The file to publish to one platform, with a signed link the provider can fetch.
 *
 * Normally that is the upload itself: the planner is asked again here, on what
 * ffprobe read from the stored file, and says it qualifies. It stays in the bucket
 * for as long as this job or any other needs it (`asset-retention.ts`).
 *
 * Otherwise the file is converted here, as the exception. The cache key is the
 * conversion, not the platform, so destinations that need the same file share one
 * object, and it is held for the publishing job that asked for it.
 */
export async function renderAssetFor(input: {
  workspaceId: string;
  postId: string;
  jobId: string;
  variantId: string;
  assetId: string;
  platform: PlatformKey;
  postType: PostTypeKey;
  kind: MediaKind;
  fit: 'crop' | 'pad' | null;
}): Promise<RenderedAsset> {
  // The destination is checked before anything is downloaded or rendered: with
  // no bucket there is nowhere to put the object, and no local copy is made.
  publishingMediaStore();

  const stored = await loadAsset(input.assetId);
  if (stored.workspaceId !== input.workspaceId) throw notFound('Media not found.');
  if (stored.status !== 'ready') {
    throw badRequest('That file is still being processed. Try again in a moment.');
  }
  if (kindOf(stored.kind) !== input.kind) {
    throw badRequest(`That file is a ${kindOf(stored.kind)}, not a ${input.kind}.`);
  }

  const row = await withDetails(stored);
  const facts = { ...factsOfAsset(row), fit: input.fit };
  const plan = planMedia({ facts, platform: input.platform, postType: input.postType });
  if (plan.action === 'blocked') {
    throw badRequest('That file does not meet this platform’s requirements.');
  }
  if (!plan.profile) {
    return {
      key: row.storageKey,
      url: await publishUrlFor({ key: row.storageKey }),
      mime: row.mime,
      width: row.width,
      height: row.height,
      durationSec: row.durationSec,
      sizeBytes: row.sizeBytes,
      profile: 'original',
    };
  }

  const { profile } = plan;
  const key = profileKey(profile);
  const hold = async (object: {
    key: string;
    mime: string;
    sizeBytes: number;
    width: number | null;
    height: number | null;
    durationSec: number | null;
    fresh?: boolean;
  }): Promise<RenderedAsset> => {
    await holdObjectForJob({
      workspaceId: input.workspaceId,
      assetId: row.id,
      postId: input.postId,
      jobId: input.jobId,
      variantId: input.variantId,
      platform: input.platform,
      key: object.key,
      profile: key,
      mime: object.mime,
      sizeBytes: object.sizeBytes,
      fresh: object.fresh,
    });
    return {
      key: object.key,
      url: await publishUrlFor({ key: object.key }),
      mime: object.mime,
      width: object.width,
      height: object.height,
      durationSec: object.durationSec,
      sizeBytes: object.sizeBytes,
      profile: key,
    };
  };

  const [cached] = await db
    .select()
    .from(mediaRenders)
    .where(and(eq(mediaRenders.assetId, row.id), eq(mediaRenders.profile, key)))
    .limit(1);
  // Another platform's limit may have been higher than this one's.
  const fits = cached && cached.sizeBytes <= profile.maxBytes;
  if (cached && fits && (await tempObjectUsable(cached.storageKey))) {
    // Reused, not re-read: no download, no render, no upload.
    return hold({
      key: cached.storageKey,
      mime: cached.mime,
      sizeBytes: cached.sizeBytes,
      width: cached.width ?? null,
      height: cached.height ?? null,
      durationSec: cached.durationSec ?? null,
    });
  }
  if (cached) await db.delete(mediaRenders).where(eq(mediaRenders.id, cached.id));

  const support = serverSupport(profile, facts, serverRenderLimits());
  if (!support.supported) {
    throw new ApiError(
      422,
      'conversion_unavailable',
      `This video has to be converted first. ${support.reason} Export it as an H.264 MP4 and post it again.`,
    );
  }
  console.info('[media] converting on the server', {
    assetId: row.id,
    platform: input.platform,
    profile: key,
    reasons: plan.reasons.map((reason) => reason.code),
  });

  const scratch = await createScratchDir('render-');
  try {
    const sourcePath = path.join(scratch, 'source');
    const found = await mediaStore().downloadToFile(row.storageKey, sourcePath);
    if (!found) throw notFound('That file is no longer stored. Upload it again.');
    countClassB();

    const extension = extensionForMime(profile.mime);
    const outPath = path.join(scratch, `render${extension}`);
    const rendered =
      profile.kind === 'image'
        ? { durationSec: null, ...(await renderImage({ sourcePath, outPath, profile })) }
        : await renderVideo({ sourcePath, outPath, profile });
    const { width, height, durationSec, sizeBytes } = rendered;

    const storageKey = renderObjectKey({
      workspaceId: input.workspaceId,
      jobId: input.jobId,
      assetId: row.id,
      profile: key,
      extension,
    });
    await publishingMediaStore().putFile({
      key: storageKey,
      filePath: outPath,
      mime: profile.mime,
      sizeBytes,
    });
    countClassA(sizeBytes);

    await db
      .insert(mediaRenders)
      .values({
        assetId: row.id,
        profile: key,
        storageKey,
        mime: profile.mime,
        sizeBytes,
        width,
        height,
        durationSec,
      })
      .onConflictDoUpdate({
        target: [mediaRenders.assetId, mediaRenders.profile],
        set: { storageKey, mime: profile.mime, sizeBytes, width, height, durationSec },
      });

    return await hold({
      key: storageKey,
      mime: profile.mime,
      sizeBytes,
      width,
      height,
      durationSec,
      fresh: true,
    });
  } finally {
    // Scratch only: the object is in the store, so nothing here is worth keeping.
    await rm(scratch, { recursive: true, force: true });
  }
}

/** Real facts for a set of assets, for the publish worker's target checks. */
export async function mediaFactsFor(assetIds: string[]): Promise<Map<string, MediaFacts>> {
  const ids = [
    ...new Set(assetIds.filter((id) => typeof id === 'string' && z.uuid().safeParse(id).success)),
  ];
  if (ids.length === 0) return new Map();
  const rows = await db.select().from(mediaAssets).where(inArray(mediaAssets.id, ids));
  return new Map(rows.map((row) => [row.id, factsOfAsset(row)]));
}

/**
 * Removes what nothing needs any more:
 *
 *  - uploads that never completed or failed their check, after a day;
 *  - files whose every post is done with them, in case the release that follows a
 *    publish was missed;
 *  - files no post ever pointed at, after MEDIA_RETENTION_HOURS.
 *
 * Rows and objects both go, so the store cannot grow without bound. A file a
 * scheduled post is waiting for is none of these, whatever its age.
 */
export async function cleanupUnreferencedAssets(): Promise<number> {
  const abandonedCutoff = new Date(Date.now() - ABANDONED_UPLOAD_HOURS * 60 * 60 * 1000);
  const unfinished = await db
    .select()
    .from(mediaAssets)
    .where(
      and(
        inArray(mediaAssets.status, ['uploading', 'failed']),
        lt(mediaAssets.createdAt, abandonedCutoff),
      ),
    )
    .orderBy(mediaAssets.createdAt)
    .limit(SWEEP_BATCH);
  let removed = 0;
  for (const row of unfinished) {
    if (await discardUpload(row)) removed += 1;
  }

  const id = sql`a.id`;
  const done = await db.execute(sql`
    select a.id
      from media_assets a
     where a.status = 'ready'
       and not ${assetInUse(id)}
       and (
         ${assetReferenced(id)}
         or a.created_at < now() - make_interval(hours => ${env.MEDIA_RETENTION_HOURS})
       )
     order by a.created_at
     limit ${SWEEP_BATCH}
  `);
  return removed + (await releaseAssets((done.rows as { id: string }[]).map((row) => row.id)));
}
