import type { PlatformKey } from '@kinsopa/shared';
import { facebookAdapter } from './facebook.js';
import { instagramAdapter } from './instagram.js';
import { tiktokAdapter } from './tiktok.js';
import type { PlatformAdapter } from './types.js';

/**
 * The one map from a platform key to its adapter.
 *
 * A platform that is not here is not publishable, whatever its capability config
 * says: threads, linkedin, youtube, pinterest and x are coming soon, so the
 * engine refuses to queue them instead of failing mid-publish.
 */
const ADAPTERS: Partial<Record<PlatformKey, PlatformAdapter>> = {
  facebook: facebookAdapter,
  instagram: instagramAdapter,
  tiktok: tiktokAdapter,
};

export function adapterFor(platform: PlatformKey): PlatformAdapter | null {
  return ADAPTERS[platform] ?? null;
}

/** True when a post can actually be sent to this platform today. */
export function isPublishablePlatform(platform: PlatformKey): boolean {
  return adapterFor(platform) !== null;
}

export { facebookAdapter, instagramAdapter, tiktokAdapter };
export type { AdapterResult, PlatformAdapter, PreparedMedia, PublishContext } from './types.js';
