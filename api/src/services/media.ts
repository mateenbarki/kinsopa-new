/**
 * The media service: the only module the rest of the API talks to.
 *
 * An upload is an R2 multipart upload from its first byte: each part the browser
 * sends is relayed into the bucket as it arrives, and completion assembles the
 * object. Nothing is staged under a media directory on this host, so the API
 * needs no writable data volume. Once the object exists, the headers of a scratch copy
 * decide what the file really is (`media/probe.ts`), never the extension, the client's
 * `content-type` or what the browser found, and the row is marked ready with real dimensions.
 * The scratch copy is deleted immediately; the bucket stays the only copy.
 *
 * A platform is always given the uploaded file itself. Converting is the browser's job,
 * without exception: this module only checks that a stored file is something the
 * platform takes, and refuses to publish it when it is not.
 *
 * Nothing here holds a whole video in memory: a part is the bounded Buffer the
 * route already received, and everything else streams.
 */

import { rm, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { randomUUID } from 'node:crypto';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  PLATFORM_CAPABILITIES,
  planMedia,
  type MediaAssetDTO,
  type MediaFacts,
  type MediaLimitsDTO,
  type PlatformKey,
  type PostTypeKey,
  type StoredMediaDTO,
  type UploadSessionDTO,
} from '@kinsopa/shared';
import { db } from '../db/client.js';
import { env } from '../env.js';
import { mediaAssets } from '../db/schema.js';
import { ApiError, badRequest, conflict, notFound } from '../lib/errors.js';
import {
  describeUpload,
  diagnosticEvent,
  r2Cleanup,
  safeExtension,
  setPhase,
} from '../media/diagnostics.js';
import { createScratchDir } from '../media/paths.js';
import {
  assertProbeMatchesDeclaration,
  probeMedia,
  type ProbeDetails,
  type ProbeResult,
} from '../media/probe.js';
import { classifyR2Error, isPermanentR2Error } from '../media/r2-errors.js';
import { mediaPublicUrl, mediaRelayUrl, partUploadUrl, requirePartToken } from '../media/sign.js';
import {
  countClassA,
  countClassB,
  mediaStore,
  originalObjectKey,
  publishingMediaStore,
  type ByteRange,
  type MultipartPart,
} from '../media/storage.js';
import { releaseAssets } from '../publish/asset-retention.js';
import {
  deleteQueuedObjects,
  queueAssetObjects,
  type QueuedObject,
} from '../publish/media-lifecycle.js';

const MB = 1024 * 1024;
/** How long a browser may keep uploading the parts of one session. */
const UPLOAD_SESSION_HOURS = 6;
const MAX_PARTS = 4096;
const DEFAULT_LIST_LIMIT = 40;

export type MediaAssetRow = typeof mediaAssets.$inferSelect;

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

/** What the browser needs to know before it prepares a file. */
export function mediaLimits(): MediaLimitsDTO {
  return { maxUploadBytes: maxUploadBytes() };
}

/** One stored file, checked for one platform. */
export interface PublishableAsset {
  /** The object key in the media store. */
  key: string;
  /** What the platform downloads from, when it does not take the bytes directly. */
  url: string;
  mime: string;
  width: number | null;
  height: number | null;
  durationSec: number | null;
  sizeBytes: number;
}

/** How long a browser has to start downloading a stored file it is going to convert. */
const SOURCE_LINK_SECONDS = 60 * 60;
/** Stored files the sweep reads again at most, so it stays short. */
const INSPECT_BATCH = 10;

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

/** The planner's view of a stored file: everything its headers say. */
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
 * Completes the multipart upload, then reads what the file actually is.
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

    // The check reads a file, so the object is fetched into scratch space. The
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
export async function discardUpload(row: MediaAssetRow): Promise<boolean> {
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

/** What a signed link opens: the stored file, and everything a response needs to say about it. */
export interface StoredFile {
  mime: string;
  sizeBytes: number;
  /** Starts the download. Not called for a request that only asks for the headers. */
  open: (range?: ByteRange) => Promise<Readable>;
}

/** The file behind a signed link. With a workspace, only that workspace's file is found. */
export async function storedFile(assetId: string, workspaceId?: string): Promise<StoredFile> {
  const row = workspaceId ? await getAssetRow(workspaceId, assetId) : await loadAsset(assetId);
  if (row.status !== 'ready') throw notFound('That media file is not available.');
  return {
    mime: row.mime,
    sizeBytes: row.sizeBytes,
    open: async (range) => {
      const stream = await mediaStore().getStream(row.storageKey, range);
      if (!stream) throw notFound('That media file is not available.');
      countClassB();
      return stream;
    },
  };
}

/**
 * The link a platform downloads. Cloudflare serves the object itself under a presigned
 * URL that lives for `MEDIA_SIGNED_URL_TTL_SECONDS`, because a platform may fetch a
 * file long after the publish call returned.
 *
 * TikTok is the exception: it only fetches photos from a domain its app has verified,
 * and nobody but Cloudflare can verify the bucket's. Its photos go through this API.
 */
async function publishUrlFor(row: MediaAssetRow, platform: PlatformKey): Promise<string> {
  if (platform === 'tiktok' && row.kind === 'image') {
    return mediaRelayUrl({ workspaceId: row.workspaceId, assetId: row.id });
  }
  return publishingMediaStore().presignGet(row.storageKey, env.MEDIA_SIGNED_URL_TTL_SECONDS);
}

/**
 * Files uploaded before the planner existed were stored without stream details, and
 * with a phone video's width and height the wrong way round. They are read once
 * more, when they are first needed. Some are in formats that were accepted then and are
 * not read any more, such as MPEG-TS: those keep what was recorded when they arrived,
 * which is enough to know that the browser has to convert them.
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
    const probe = await probeMedia(filePath).catch((error: unknown) => {
      if (error instanceof ApiError && error.statusCode < 500) return null;
      throw error;
    });
    const [updated] = await db
      .update(mediaAssets)
      .set(
        probe
          ? probedColumns(probe)
          : {
              metadata: sql`coalesce(${mediaAssets.metadata}, '{}'::jsonb) || '{"probe": {}}'::jsonb`,
            },
      )
      .where(eq(mediaAssets.id, row.id))
      .returning();
    return updated ?? row;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/**
 * A stored file as the browser needs it to convert it there: what it is and a link to download it. This is how a file that was uploaded before the browser
 * prepared everything gets ready for a platform.
 */
export async function storedMediaFor(
  workspaceId: string,
  assetId: string,
): Promise<StoredMediaDTO> {
  const row = await getAssetRow(workspaceId, assetId);
  if (row.status !== 'ready') throw notFound('That media file is not available.');
  return {
    assetId,
    fileName: row.fileName,
    facts: factsOfAsset(await withDetails(row)),
    url: mediaPublicUrl({ assetId, variant: 'original', ttlSeconds: SOURCE_LINK_SECONDS }),
  };
}

/** Why a stored file cannot go to a platform as it is, in words that follow its name. */
export function preparationMessage(platform: PlatformKey, reasons: { message: string }[]): string {
  const name = PLATFORM_CAPABILITIES[platform].shortLabel;
  const why = reasons.map((reason) => reason.message).join(', ');
  return `This file has to be converted first: ${name} ${why}. Kinsopa converts files on your device, so open this post and prepare its files there.`;
}

/**
 * The stored file for one platform, with a signed link the platform can fetch.
 *
 * The browser prepared it, but what a browser says is not proof: the planner is asked
 * again here, on what this API read from the stored bytes. A file that would still need
 * a conversion is refused. It is never converted here.
 */
export async function publishableAsset(input: {
  workspaceId: string;
  assetId: string;
  platform: PlatformKey;
  postType: PostTypeKey;
  kind: MediaKind;
  fit: 'crop' | 'pad' | null;
}): Promise<PublishableAsset> {
  publishingMediaStore();

  const stored = await getAssetRow(input.workspaceId, input.assetId);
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
  if (plan.action === 'convert') {
    throw new ApiError(
      422,
      'preparation_required',
      preparationMessage(input.platform, plan.reasons),
    );
  }
  return {
    key: row.storageKey,
    url: await publishUrlFor(row, input.platform),
    mime: row.mime,
    width: row.width,
    height: row.height,
    durationSec: row.durationSec,
    sizeBytes: row.sizeBytes,
  };
}

/** The workspace's own finished files among these ids. */
async function readyAssets(workspaceId: string, assetIds: string[]): Promise<MediaAssetRow[]> {
  const ids = [...new Set(assetIds.filter((id) => z.uuid().safeParse(id).success))];
  if (ids.length === 0) return [];
  return db
    .select()
    .from(mediaAssets)
    .where(
      and(
        eq(mediaAssets.workspaceId, workspaceId),
        eq(mediaAssets.status, 'ready'),
        inArray(mediaAssets.id, ids),
      ),
    );
}

/** What is recorded about a workspace's files. Another workspace's ids are not found. */
export async function mediaFactsFor(
  workspaceId: string,
  assetIds: string[],
): Promise<Map<string, MediaFacts>> {
  const rows = await readyAssets(workspaceId, assetIds);
  return new Map(rows.map((row) => [row.id, factsOfAsset(row)]));
}

/** The same, reading files again that were stored before all of it was recorded. */
export async function verifiedFactsFor(
  workspaceId: string,
  assetIds: string[],
): Promise<Map<string, MediaFacts>> {
  const facts = new Map<string, MediaFacts>();
  for (const row of await readyAssets(workspaceId, assetIds)) {
    facts.set(row.id, factsOfAsset(await withDetails(row)));
  }
  return facts;
}

/**
 * Reads the files of waiting posts that were stored before their details were recorded,
 * so that a scheduled post which needs its files prepared says so before its time comes
 * and not by failing at it. Reading only: nothing is converted.
 */
export async function inspectScheduledAssets(): Promise<number> {
  const result = await db.execute(sql`
    select distinct a.id
      from media_assets a
      join post_variants v
        on v.media @> jsonb_build_array(jsonb_build_object('assetId', a.id::text))
      join publish_jobs j on j.variant_id = v.id and j.status = 'queued'
     where a.status = 'ready' and not coalesce(a.metadata, '{}'::jsonb) ? 'probe'
     limit ${INSPECT_BATCH}
  `);
  let inspected = 0;
  for (const { id } of result.rows as { id: string }[]) {
    try {
      await withDetails(await loadAsset(id));
      inspected += 1;
    } catch {
      // Unreadable or gone: the publish itself reports that.
    }
  }
  return inspected;
}
