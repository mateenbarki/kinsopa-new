/**
 * The media service: the only module the rest of the API talks to.
 *
 * Uploads arrive in parts, are staged on local disk, joined into one original and
 * streamed into the media store (Cloudflare R2) — once. ffprobe then decides what
 * the file really is (the extension and the client's `content-type` are never
 * trusted) and the row is marked ready with real dimensions. Local disk holds
 * nothing durable: the staging copy is removed as soon as the object is stored,
 * and a render is written to scratch space, uploaded, and thrown away.
 *
 * Renders are produced per platform *shape* and cached in `media_renders`, so one
 * upload is converted once per shape, not once per destination: Instagram,
 * Facebook and Threads ask for the same JPEG and get the same object.
 *
 * Nothing here reads a whole video into memory: parts are bounded Buffers, the
 * join is a stream copy, and the store streams in and out.
 */

import { once } from 'node:events';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, rm, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { randomUUID } from 'node:crypto';
import { and, desc, eq, inArray, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  renderProfileFor,
  type MediaAssetDTO,
  type PlatformKey,
  type PostTypeKey,
  type UploadSessionDTO,
} from '@kinsopa/shared';
import { db } from '../db/client.js';
import { env } from '../env.js';
import { mediaAssets, mediaRenders } from '../db/schema.js';
import { ApiError, badRequest, notFound } from '../lib/errors.js';
import {
  assetDir,
  extensionForMime,
  originalPath,
  partPath,
  renderProfileKey,
} from '../media/paths.js';
import { assertProbeMatchesDeclaration, probeMedia } from '../media/probe.js';
import { renderImage, renderVideo, type RatioMode } from '../media/process.js';
import { mediaPublicUrl, partUploadUrl, requirePartToken } from '../media/sign.js';
import {
  countClassA,
  countClassB,
  mediaStore,
  originalObjectKey,
  publishingMediaStore,
  renderObjectKey,
} from '../media/storage.js';
import { scrub } from '../publish/adapters/http.js';
import { deleteAssetObjects, holdObjectForJob, tempObjectUsable } from '../publish/media-lifecycle.js';

const MB = 1024 * 1024;
/** How long a browser may keep uploading the parts of one session. */
const UPLOAD_SESSION_HOURS = 6;
/** Abandoned uploads are swept after a day. */
const ABANDONED_UPLOAD_HOURS = 24;
const MAX_PARTS = 4096;
const DEFAULT_LIST_LIMIT = 40;

export type MediaAssetRow = typeof mediaAssets.$inferSelect;
export type MediaRenderRow = typeof mediaRenders.$inferSelect;

export type MediaKind = 'image' | 'video';

/** Bytes per upload part, from UPLOAD_PART_MB. */
export function partSizeBytes(): number {
  return env.UPLOAD_PART_MB * MB;
}

export function maxUploadBytes(): number {
  return env.MAX_UPLOAD_MB * MB;
}

export interface AssetFacts {
  kind: MediaKind;
  mimeType: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  durationSec: number | null;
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

/**
 * Starts a resumable upload: one row in `uploading`, one directory for the
 * parts, and one signed URL per part. The browser slices the file itself.
 */
export async function createUploadSession(input: {
  workspaceId: string;
  userId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  kind: MediaKind;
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

  const assetId = randomUUID();
  const dir = assetDir(input.workspaceId, assetId);
  await mkdir(dir, { recursive: true });

  await db.insert(mediaAssets).values({
    id: assetId,
    workspaceId: input.workspaceId,
    userId: input.userId,
    kind: input.kind,
    fileName: sanitizeFileName(input.fileName),
    mime,
    sizeBytes: input.sizeBytes,
    storageKey: originalObjectKey(input.workspaceId, assetId),
    status: 'uploading',
    metadata: { partSize, partCount, declaredMime: mime },
  });

  return {
    assetId,
    partSize,
    parts: Array.from({ length: partCount }, (_, index) => ({
      index: index + 1,
      url: partUploadUrl({ assetId, part: index + 1 }),
    })),
    expiresAt: new Date(Date.now() + UPLOAD_SESSION_HOURS * 60 * 60 * 1000).toISOString(),
  };
}

/**
 * Stores one part. The signed token is the credential, so no session is needed:
 * it names the asset, the part number and when it stops being accepted.
 */
export async function appendPart(input: { token: string; body: Buffer }): Promise<void> {
  const claims = requirePartToken(input.token);
  const row = await loadAsset(claims.assetId);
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
    throw badRequest(`Each part must be ${env.UPLOAD_PART_MB} MB or less.`);
  }
  if (claims.part < partCount && input.body.length !== partSize) {
    throw badRequest(
      `Part ${claims.part} is ${formatBytes(input.body.length)}; every part except the last must be ${formatBytes(partSize)}.`,
    );
  }

  const target = partPath(row.workspaceId, row.id, claims.part);
  // A retried PUT with the same bytes is not an error; keep the first copy.
  try {
    const existing = await stat(target);
    if (existing.size === input.body.length) return;
  } catch {
    // Not written yet.
  }

  await mkdir(assetDir(row.workspaceId, row.id), { recursive: true });
  await writeFile(target, input.body);
}

/** Streams the parts, in order, into the original file. Never buffers a video. */
async function joinParts(dir: string, target: string, partCount: number): Promise<void> {
  for (let part = 1; part <= partCount; part += 1) {
    const info = await stat(path.join(dir, `part-${part}`)).catch(() => null);
    if (!info || info.size === 0) {
      throw badRequest(`Part ${part} of that upload has not arrived yet.`);
    }
  }

  const out = createWriteStream(target, { flags: 'w' });
  let writeError: Error | null = null;
  out.on('error', (error: Error) => {
    writeError = error;
  });

  try {
    for (let part = 1; part <= partCount; part += 1) {
      const input = createReadStream(path.join(dir, `part-${part}`));
      for await (const chunk of input) {
        if (writeError) throw writeError;
        if (!out.write(chunk as Buffer)) await once(out, 'drain');
      }
    }
    out.end();
    await once(out, 'finish');
    if (writeError) throw writeError;
  } finally {
    out.destroy();
  }
}

async function removeParts(dir: string, partCount: number): Promise<void> {
  for (let part = 1; part <= partCount; part += 1) {
    await unlink(path.join(dir, `part-${part}`)).catch(() => {});
  }
}

/**
 * Streams a staged file into the media store. One user-safe message either way:
 * a bucket that is unreachable is our problem, not something to explain with an
 * S3 error string.
 */
async function storeOriginal(input: {
  key: string;
  filePath: string;
  mime: string;
  sizeBytes: number;
}): Promise<void> {
  try {
    await mediaStore().putFile(input);
    countClassA(input.sizeBytes);
  } catch (error) {
    console.error('[media] storing the upload failed', {
      message: scrub(error instanceof Error ? error.message : 'unknown error'),
    });
    throw new ApiError(
      503,
      'media_storage_unavailable',
      'That file could not be stored. Try again in a moment.',
    );
  }
}

/**
 * Joins the parts, then asks ffprobe what the file actually is. The real MIME
 * type, dimensions, duration and codecs replace what the client claimed. A size
 * that differs from the declared size — by even one byte — is refused.
 */
export async function completeUpload(input: {
  workspaceId: string;
  assetId: string;
}): Promise<MediaAssetDTO> {
  const row = await getAssetRow(input.workspaceId, input.assetId);
  if (row.status === 'ready') return toAssetDTO(row);
  if (row.status === 'failed') {
    throw badRequest(
      row.errorMessage ?? 'That upload failed. Upload the file again to retry it.',
    );
  }

  const partSize = partSizeBytes();
  const partCount = partCountFor(row.sizeBytes, partSize);
  const dir = assetDir(row.workspaceId, row.id);
  const target = originalPath(row.workspaceId, row.id);

  await mkdir(dir, { recursive: true });
  // Missing parts leave the session resumable; nothing is marked failed yet.
  await joinParts(dir, target, partCount);

  try {
    const info = await stat(target);
    if (info.size !== row.sizeBytes) {
      throw badRequest(
        `That upload is ${info.size.toLocaleString('en-US')} bytes, but the file is ${row.sizeBytes.toLocaleString('en-US')} bytes. Upload it again.`,
      );
    }

    const probe = assertProbeMatchesDeclaration(await probeMedia(target), row.mime);

    // The original is streamed into the media store before the row is marked
    // ready: a row that says "ready" always points at bytes that exist, and an
    // interrupted upload is a row that still says "uploading" and is swept later.
    await storeOriginal({
      key: row.storageKey,
      filePath: target,
      mime: probe.mimeType,
      sizeBytes: info.size,
    });

    const updated = await db
      .update(mediaAssets)
      .set({
        kind: probe.kind,
        mime: probe.mimeType,
        width: probe.width,
        height: probe.height,
        durationSec: probe.durationSec,
        videoCodec: probe.videoCodec,
        audioCodec: probe.audioCodec,
        status: 'ready',
        errorMessage: null,
        updatedAt: new Date(),
      })
      .where(eq(mediaAssets.id, row.id))
      .returning();

    await removeParts(dir, partCount);
    // The store is now the only copy of the original; the staging file is not
    // a second source of truth and would only drift from it.
    await rm(target, { force: true });
    const ready = updated[0];
    if (!ready) throw new ApiError(500, 'internal_error', 'Something went wrong.');
    return toAssetDTO(ready);
  } catch (error) {
    const message =
      error instanceof ApiError ? error.message : 'That file could not be read. Try another file.';
    await db
      .update(mediaAssets)
      .set({ status: 'failed', errorMessage: message, updatedAt: new Date() })
      .where(eq(mediaAssets.id, row.id));
    // Nothing here can be retried: the parts and the broken original go away.
    await rm(dir, { recursive: true, force: true });
    throw error instanceof ApiError
      ? error
      : new ApiError(422, 'media_processing_failed', message);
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

export async function deleteAsset(workspaceId: string, assetId: string): Promise<void> {
  const deleted = await db
    .delete(mediaAssets)
    .where(and(eq(mediaAssets.id, assetId), eq(mediaAssets.workspaceId, workspaceId)))
    .returning({ id: mediaAssets.id, storageKey: mediaAssets.storageKey });
  const removed = deleted[0];
  if (!removed) throw notFound('Media not found.');

  // The user's own upload goes, together with every temporary render of it. The
  // store's delete is idempotent, so a half-finished cleanup is safe to repeat.
  await deleteAssetObjects({ assetId, originalKey: removed.storageKey });
  await db.delete(mediaRenders).where(eq(mediaRenders.assetId, assetId));
  await rm(assetDir(workspaceId, assetId), { recursive: true, force: true });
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
 * The file to publish to one platform: rendered once per shape and stored in the
 * media store, with a signed link the provider can fetch.
 *
 * The cache key is the render *spec*, not the platform: seven destinations that
 * want the same JPEG share one render row, one uploaded object and one signed
 * link. The object is held for the publishing job that asked for it, so the
 * lifecycle sweep cannot delete it while any destination still needs it.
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

  const row = await loadAsset(input.assetId);
  if (row.workspaceId !== input.workspaceId) throw notFound('Media not found.');
  if (row.status !== 'ready') {
    throw badRequest('That file is still being processed. Try again in a moment.');
  }
  if (kindOf(row.kind) !== input.kind) {
    throw badRequest(`That file is a ${kindOf(row.kind)}, not a ${input.kind}.`);
  }

  const profile = renderProfileFor(input.platform, input.postType, input.kind, input.fit);
  // Stories are always 9:16; a fit only exists for the feed shapes. Without a
  // choice, pad: a white/black canvas never loses part of the user's picture.
  const mode: RatioMode = input.fit ?? (profile.targetRatio !== null ? 'pad' : null);
  const profileKey = renderProfileKey({
    mime: profile.mime,
    maxEdge: profile.maxEdge,
    targetRatio: profile.targetRatio,
    mode,
  });
  const extension = extensionForMime(profile.mime);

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
      profile: profileKey,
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
      profile: profileKey,
    };
  };

  const cachedRows = await db
    .select()
    .from(mediaRenders)
    .where(and(eq(mediaRenders.assetId, row.id), eq(mediaRenders.profile, profileKey)))
    .limit(1);
  const cached = cachedRows[0];
  if (cached && (await tempObjectUsable(cached.storageKey))) {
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

  const scratch = await mkdtemp(path.join(env.MEDIA_TMP_DIR, 'render-'));
  try {
    const sourcePath = path.join(scratch, 'source');
    const found = await mediaStore().downloadToFile(row.storageKey, sourcePath);
    if (!found) throw notFound('That file is no longer stored. Upload it again.');
    countClassB();

    const outPath = path.join(scratch, `render${extension}`);
    let width: number | null;
    let height: number | null;
    let durationSec: number | null;
    let sizeBytes: number;

    if (input.kind === 'image') {
      const rendered = await renderImage({ sourcePath, outPath, profile, mode });
      width = rendered.width;
      height = rendered.height;
      durationSec = null;
      sizeBytes = rendered.sizeBytes;
    } else {
      const rendered = await renderVideo({ sourcePath, outPath, profile, mode });
      width = rendered.width;
      height = rendered.height;
      durationSec = rendered.durationSec;
      sizeBytes = rendered.sizeBytes;
    }

    const storageKey = renderObjectKey({
      workspaceId: input.workspaceId,
      jobId: input.jobId,
      assetId: row.id,
      profile: profileKey,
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
        profile: profileKey,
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
export async function mediaFactsFor(assetIds: string[]): Promise<Map<string, AssetFacts>> {
  const facts = new Map<string, AssetFacts>();
  const ids = [
    ...new Set(assetIds.filter((id) => typeof id === 'string' && z.uuid().safeParse(id).success)),
  ];
  if (ids.length === 0) return facts;

  const rows = await db.select().from(mediaAssets).where(inArray(mediaAssets.id, ids));
  for (const row of rows) {
    facts.set(row.id, {
      kind: kindOf(row.kind),
      mimeType: row.mime,
      sizeBytes: row.sizeBytes,
      width: row.width ?? null,
      height: row.height ?? null,
      durationSec: row.durationSec ?? null,
    });
  }
  return facts;
}

/** Removes the local staging directory of an upload. The store is handled separately. */
async function deleteAssetFiles(workspaceId: string, assetId: string): Promise<void> {
  await rm(assetDir(workspaceId, assetId), { recursive: true, force: true });
}

/**
 * Removes what nothing needs any more:
 *
 *  - uploads that never completed (status `uploading`, older than 24 h);
 *  - ready assets no post variant points at, older than MEDIA_RETENTION_HOURS.
 *
 * Rows and files both go, so the store cannot grow without bound.
 */
export async function cleanupUnreferencedAssets(): Promise<number> {
  const abandonedCutoff = new Date(Date.now() - ABANDONED_UPLOAD_HOURS * 60 * 60 * 1000);

  const abandoned = await db
    .select({
      id: mediaAssets.id,
      workspaceId: mediaAssets.workspaceId,
      storageKey: mediaAssets.storageKey,
    })
    .from(mediaAssets)
    .where(and(eq(mediaAssets.status, 'uploading'), lt(mediaAssets.createdAt, abandonedCutoff)));

  const unreferenced = (
    await db.execute(sql`
      select a.id, a.workspace_id, a.storage_key
      from media_assets a
      where a.status = 'ready'
        and a.created_at < now() - make_interval(hours => ${env.MEDIA_RETENTION_HOURS})
        and not exists (
          select 1
          from post_variants v
          where jsonb_typeof(v.media) = 'array'
            and v.media @> jsonb_build_array(jsonb_build_object('assetId', a.id::text))
        )
    `)
  ).rows as { id: string; workspace_id: string; storage_key: string }[];

  const targets = [
    ...abandoned,
    ...unreferenced.map((row) => ({
      id: row.id,
      workspaceId: row.workspace_id,
      storageKey: row.storage_key,
    })),
  ];
  if (targets.length === 0) return 0;

  const ids = targets.map((row) => row.id);
  await db.delete(mediaAssets).where(inArray(mediaAssets.id, ids));
  for (const target of targets) {
    await deleteAssetFiles(target.workspaceId, target.id);
    // The stored original and every temporary render of it go too; both deletes
    // are idempotent, so a failure here is retried by the next sweep.
    await deleteAssetObjects({ assetId: target.id, originalKey: target.storageKey });
  }
  return targets.length;
}
