import { and, eq, inArray } from 'drizzle-orm';
import type { MediaFacts, PlatformKey, PostTypeKey } from '@kinsopa/shared';
import { db } from '../db/client.js';
import { mediaAssets } from '../db/schema.js';
import { scrub } from './adapters/http.js';
import {
  cleanupUnreferencedAssets,
  mediaFactsFor,
  renderAssetFor,
} from '../services/media.js';
import type { PreparedMedia } from './adapters/types.js';

/**
 * The boundary between the publishing engine and the media pipeline.
 *
 * The engine asks for "this file, for this platform, as this post type, with
 * this crop/pad choice" and gets back a local path plus a signed, expiring URL.
 * It never learns how a render is produced; the media pipeline never learns what
 * a publish job is.
 *
 * Two things here are deliberate:
 *
 * - Facts are read from the media pipeline (`mediaFactsFor`), never from what the
 *   browser claimed, so the shared content rules judge the real file.
 * - When the pipeline cannot answer, the facts fall back to the `media_assets`
 *   rows rather than to the request, so a missing file is reported as missing.
 */

export interface MediaItemInput {
  assetId: string;
  kind: 'image' | 'video';
  fit?: 'crop' | 'pad' | null;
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
 * Renders each file for this platform and post type, then hands the engine what
 * the adapter needs: a local path for direct uploads and a signed URL for
 * providers that fetch the file themselves.
 *
 * A file that cannot be rendered fails this variant with the pipeline's own
 * user-safe message — never a partially uploaded post.
 */
export async function prepareMedia(input: {
  workspaceId: string;
  platform: PlatformKey;
  postType: PostTypeKey;
  items: MediaItemInput[];
}): Promise<PreparedMedia[]> {
  const prepared: PreparedMedia[] = [];

  for (const item of input.items) {
    const rendered = await renderAssetFor({
      assetId: item.assetId,
      platform: input.platform,
      postType: input.postType,
      kind: item.kind,
      fit: item.fit ?? null,
    });

    prepared.push({
      kind: item.kind,
      path: rendered.path,
      url: rendered.url,
      mime: rendered.mime,
      width: numberOrNull(rendered.width),
      height: numberOrNull(rendered.height),
      durationSec: numberOrNull(rendered.durationSec),
      sizeBytes: numberOrNull(rendered.sizeBytes) ?? 0,
    });
  }

  return prepared;
}

/** The periodic sweep of files no variant references any more. */
export async function cleanupMedia(): Promise<number> {
  return cleanupUnreferencedAssets();
}
