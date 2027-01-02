import { rm } from 'node:fs/promises';
import path from 'node:path';
import type { PlatformKey, PostTypeKey } from '@kinsopa/shared';
import { notFound } from '../lib/errors.js';
import { createScratchDir, extensionForMime } from '../media/paths.js';
import { countClassB, publishingMediaStore } from '../media/storage.js';
import { publishableAsset } from '../services/media.js';
import type { PreparedMedia } from './adapters/types.js';

/**
 * The boundary between the publishing engine and the stored media.
 *
 * The engine asks for "these files, for this platform, as this post type" and gets back a
 * signed URL the provider can fetch plus a lazy way to get the bytes for providers that
 * upload them directly. Nothing is converted on the way: a file the platform would not
 * take as it is stops the publish with an explanation.
 *
 * A local copy is only made when an adapter actually asks for one (`localFile()`), so a
 * publish that is served entirely by URLs costs no download at all.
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

/**
 * Checks every file of one publishing job and hands it over as a signed URL. A provider
 * that wants the bytes instead gets a local copy on demand, which the engine removes when
 * the attempt ends.
 */
export async function prepareMedia(input: {
  workspaceId: string;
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
      const stored = await publishableAsset({
        workspaceId: input.workspaceId,
        assetId: item.assetId,
        platform: input.platform,
        postType: input.postType,
        kind: item.kind,
        fit: item.fit ?? null,
      });

      let cachedPath: string | null = null;
      media.push({
        kind: item.kind,
        url: stored.url,
        mime: stored.mime,
        width: stored.width,
        height: stored.height,
        durationSec: stored.durationSec,
        sizeBytes: stored.sizeBytes,
        localFile: async (): Promise<string> => {
          if (cachedPath) return cachedPath;
          const dir = await createScratchDir('publish-');
          scratchDirs.push(dir);
          const destination = path.join(dir, `media${extensionForMime(stored.mime)}`);
          const found = await publishingMediaStore().downloadToFile(stored.key, destination);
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
