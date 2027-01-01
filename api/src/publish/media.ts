import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { and, eq, inArray } from 'drizzle-orm';
import type { MediaFacts, PlatformKey, PostTypeKey } from '@kinsopa/shared';
import { db } from '../db/client.js';
import { mediaAssets } from '../db/schema.js';
import { env } from '../env.js';
import { notFound } from '../lib/errors.js';
import { extensionForMime } from '../media/paths.js';
import { countClassB, publishingMediaStore } from '../media/storage.js';
import { cleanupUnreferencedAssets, mediaFactsFor, renderAssetFor } from '../services/media.js';
import { scrub } from './adapters/http.js';
import type { PreparedMedia } from './adapters/types.js';
import { sweepTempMedia, type SweepResult } from './media-lifecycle.js';

/**
 * The boundary between the publishing engine and the media pipeline.
 *
 * The engine asks for "these files, for this platform, as this post type, with
 * this crop/pad choice, for this job" and gets back a signed URL the provider can
 * fetch plus a lazy way to get the bytes for providers that upload them directly.
 * It never learns how a render is produced, which store holds it, or what a
 * lifecycle reference is; the media pipeline never learns what a publish job is
 * beyond the id it must hold the object under.
 *
 * Two things here are deliberate:
 *
 * - Facts are read from the media pipeline (`mediaFactsFor`), never from what the
 *   browser claimed, so the shared content rules judge the real file.
 * - A local copy is only made when an adapter actually asks for one
 *   (`localFile()`), so a publish that is served entirely by URLs costs no
 *   download at all.
 */

export interface MediaItemInput {
  assetId: string;
  kind: 'image' | 'video';
  fit?: 'crop' | 'pad' | null;
}

export interface PreparedMediaBatch {
  media: PreparedMedia[];
  /** Removes the local copies made for byte uploads. Safe to call more than once. */
  cleanup: () => Promise<void>;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** The stored facts of the assets, straight from the media table. */
async function assetFactsFromDb(
  workspaceId: string,
  assetIds: string[],
): Promise<Map<string, MediaFacts>> {
  const map = new Map<string, MediaFacts>();
  if (assetIds.length === 0) return map;

  const rows = await db
    .select({
      id: mediaAssets.id,
      kind: mediaAssets.kind,
      mime: mediaAssets.mime,
      sizeBytes: mediaAssets.sizeBytes,
      width: mediaAssets.width,
      height: mediaAssets.height,
      durationSec: mediaAssets.durationSec,
    })
    .from(mediaAssets)
    .where(and(eq(mediaAssets.workspaceId, workspaceId), inArray(mediaAssets.id, assetIds)));

  for (const row of rows) {
    map.set(row.id, {
      kind: row.kind === 'video' ? 'video' : 'image',
      mimeType: row.mime,
      sizeBytes: Number(row.sizeBytes),
      width: row.width,
      height: row.height,
      durationSec: row.durationSec,
      fit: null,
    });
  }
  return map;
}

/**
 * The real facts of the chosen files, for the shared content rules. The media
 * pipeline is the authority; the table read is only a fallback so a check never
 * fails open (an unknown file must look missing, not valid).
 */
export async function mediaFactsForAssets(input: {
  workspaceId: string;
  assetIds: string[];
}): Promise<Map<string, MediaFacts>> {
  const assetIds = [...new Set(input.assetIds)];
  if (assetIds.length === 0) return new Map();

  try {
    const facts = await mediaFactsFor(assetIds);
    if (facts.size > 0) return facts;
  } catch (error) {
    console.error('[publish] media facts lookup failed', {
      message: error instanceof Error ? scrub(error.message) : 'unknown error',
    });
  }
  return assetFactsFromDb(input.workspaceId, assetIds);
}

/**
 * Prepares every file of one publishing job: the platform render is uploaded to
 * the media store once per shape, held for this job, and handed over as a signed
 * URL. A provider that wants the bytes instead gets a local copy on demand, which
 * the engine removes when the attempt ends.
 */
export async function prepareMedia(input: {
  workspaceId: string;
  postId: string;
  jobId: string;
  variantId: string;
  platform: PlatformKey;
  postType: PostTypeKey;
  items: MediaItemInput[];
}): Promise<PreparedMediaBatch> {
  const media: PreparedMedia[] = [];
  const scratchDirs: string[] = [];

  const cleanup = async (): Promise<void> => {
    while (scratchDirs.length > 0) {
      const dir = scratchDirs.pop();
      if (dir) await rm(dir, { recursive: true, force: true });
    }
  };

  try {
    for (const item of input.items) {
      const rendered = await renderAssetFor({
        workspaceId: input.workspaceId,
        postId: input.postId,
        jobId: input.jobId,
        variantId: input.variantId,
        assetId: item.assetId,
        platform: input.platform,
        postType: input.postType,
        kind: item.kind,
        fit: item.fit ?? null,
      });

      let cachedPath: string | null = null;
      media.push({
        kind: item.kind,
        url: rendered.url,
        mime: rendered.mime,
        width: numberOrNull(rendered.width),
        height: numberOrNull(rendered.height),
        durationSec: numberOrNull(rendered.durationSec),
        sizeBytes: numberOrNull(rendered.sizeBytes) ?? 0,
        localFile: async (): Promise<string> => {
          if (cachedPath) return cachedPath;
          const dir = await mkdtemp(path.join(env.MEDIA_TMP_DIR, 'publish-'));
          scratchDirs.push(dir);
          const destination = path.join(dir, `media${extensionForMime(rendered.mime)}`);
          const found = await publishingMediaStore().downloadToFile(rendered.key, destination);
          if (!found) {
            throw notFound('That media file is no longer available. Publish it again.');
          }
          countClassB();
          cachedPath = destination;
          return destination;
        },
      });
    }
  } catch (error) {
    await cleanup();
    throw error;
  }

  return { media, cleanup };
}

/**
 * The periodic media sweep: temporary publishing objects that no destination
 * needs, plus user uploads nothing references any more.
 */
export async function cleanupMedia(): Promise<{ assets: number; objects: SweepResult }> {
  const objects = await sweepTempMedia();
  const assets = await cleanupUnreferencedAssets();
  return { assets, objects };
}
