/**
 * The media service: the only module the rest of the API talks to.
 *
 * Uploads arrive in parts, land as files on disk, and are joined into one
 * original. ffprobe then decides what the file really is — the extension and the
 * client's `content-type` are never trusted — and the row is marked ready with
 * real dimensions. Renders are produced per platform shape and cached in
 * `media_renders`, so one upload is converted once per shape, not once per
 * publish attempt.
 *
 * Nothing here reads a whole video into memory: parts are bounded Buffers and
 * joining is a stream copy.
 */

import { once } from 'node:events';
import { createReadStream, createWriteStream } from 'node:fs';
import { access, mkdir, rm, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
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
  originalStorageKey,
  partPath,
  renderDir,
  renderPath,
  renderStorageKey,
  resolveStorageKey,
} from '../media/paths.js';
import { assertProbeMatchesDeclaration, probeMedia } from '../media/probe.js';
import { renderImage, renderVideo, type RatioMode } from '../media/process.js';
import { mediaPublicUrl, partUploadUrl, requirePartToken } from '../media/sign.js';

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
  path: string;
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

async function exists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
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
    storageKey: originalStorageKey(input.workspaceId, assetId),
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
    .returning({ id: mediaAssets.id });
  if (deleted.length === 0) throw notFound('Media not found.');

  await rm(assetDir(workspaceId, assetId), { recursive: true, force: true });
  await rm(renderDir(assetId), { recursive: true, force: true });
}

/**
 * The file behind a signed link. `variant` is `original` or a render profile
 * key; anything else is a 404, so a guessed profile cannot probe the store.
 */
export async function mediaFilePathFor(
  assetId: string,
  variant: string,
): Promise<{ path: string; mime: string; sizeBytes: number }> {
  if (variant === 'original') {
    const row = await loadAsset(assetId);
    if (row.status !== 'ready') throw notFound('That media file is not available.');
    const filePath = resolveStorageKey(row.storageKey);
    const info = await stat(filePath).catch(() => null);
    if (!info) throw notFound('That media file is not available.');
    return { path: filePath, mime: row.mime, sizeBytes: info.size };
  }

  const rows = await db
    .select()
    .from(mediaRenders)
    .where(and(eq(mediaRenders.assetId, assetId), eq(mediaRenders.profile, variant)))
    .limit(1);
  const render = rows[0];
  if (!render) throw notFound('That media file is not available.');
  const filePath = resolveStorageKey(render.storageKey);
  const info = await stat(filePath).catch(() => null);
  if (!info) throw notFound('That media file is not available.');
  return { path: filePath, mime: render.mime, sizeBytes: info.size };
}

/**
 * The file to publish to one platform: rendered once per (platform, kind, post
 * type, fit) and cached in `media_renders` with a signed, short-lived URL the
 * provider can fetch.
 */
export async function renderAssetFor(input: {
  assetId: string;
  platform: PlatformKey;
  postType: PostTypeKey;
  kind: MediaKind;
  fit: 'crop' | 'pad' | null;
}): Promise<RenderedAsset> {
  const row = await loadAsset(input.assetId);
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
  const profileKey = [input.platform, input.kind, input.postType, mode ?? 'auto'].join(':');
  const extension = extensionForMime(profile.mime);

  const cachedRows = await db
    .select()
    .from(mediaRenders)
    .where(and(eq(mediaRenders.assetId, row.id), eq(mediaRenders.profile, profileKey)))
    .limit(1);
  const cached = cachedRows[0];
  if (cached) {
    const cachedPath = resolveStorageKey(cached.storageKey);
    if (await exists(cachedPath)) {
      return {
        path: cachedPath,
        url: mediaPublicUrl({ assetId: row.id, variant: profileKey }),
        mime: cached.mime,
        width: cached.width ?? null,
        height: cached.height ?? null,
        durationSec: cached.durationSec ?? null,
        sizeBytes: cached.sizeBytes,
        profile: profileKey,
      };
    }
    await db.delete(mediaRenders).where(eq(mediaRenders.id, cached.id));
  }

  const sourcePath = resolveStorageKey(row.storageKey);
  if (!(await exists(sourcePath))) {
    throw notFound('That file is no longer on this server. Upload it again.');
  }

  const outPath = renderPath(row.id, profileKey, extension);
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

  const storageKey = renderStorageKey(row.id, profileKey, extension);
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

  return {
    path: outPath,
    url: mediaPublicUrl({ assetId: row.id, variant: profileKey }),
    mime: profile.mime,
    width,
    height,
    durationSec,
    sizeBytes,
    profile: profileKey,
  };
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

async function deleteAssetFiles(workspaceId: string, assetId: string): Promise<void> {
  await rm(assetDir(workspaceId, assetId), { recursive: true, force: true });
  await rm(renderDir(assetId), { recursive: true, force: true });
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
    .select({ id: mediaAssets.id, workspaceId: mediaAssets.workspaceId })
    .from(mediaAssets)
    .where(and(eq(mediaAssets.status, 'uploading'), lt(mediaAssets.createdAt, abandonedCutoff)));

  const unreferenced = (
    await db.execute(sql`
      select a.id, a.workspace_id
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
  ).rows as { id: string; workspace_id: string }[];

  const targets = [
    ...abandoned,
    ...unreferenced.map((row) => ({ id: row.id, workspaceId: row.workspace_id })),
  ];
  if (targets.length === 0) return 0;

  const ids = targets.map((row) => row.id);
  await db.delete(mediaAssets).where(inArray(mediaAssets.id, ids));
  for (const target of targets) {
    await deleteAssetFiles(target.workspaceId, target.id);
  }
  return targets.length;
}
