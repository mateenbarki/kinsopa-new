import type { PlatformKey, PostTypeKey } from '@kinsopa/shared';
import type { TokenBundle } from '../../services/tokens.js';

/**
 * The contract every platform adapter implements.
 *
 * An adapter never decides *whether* a post may go to a platform — the shared
 * rules (`checkTarget`) and the engine did that before queueing. It takes the media
 * the engine prepared for this platform and post type,
 * publishes exactly that (never cropping, trimming or converting anything)
 * and reports what the provider said.
 */

/** One file that meets this platform's requirements for the post type. */
export interface PreparedMedia {
  kind: 'image' | 'video';
  /**
   * Signed, expiring URL for providers that fetch the file themselves. It stays
   * valid for the whole download window (`MEDIA_SIGNED_URL_TTL_SECONDS`). On the bucket's
   * own host, except for TikTok photos, which come from this API.
   */
  url: string;
  /**
   * Absolute path of a local copy, for providers that take the bytes directly.
   * Downloaded on first use and removed when the attempt ends, so a publish that
   * only needs the URL never pays for the bytes.
   */
  localFile: () => Promise<string>;
  mime: string;
  width: number | null;
  height: number | null;
  durationSec: number | null;
  sizeBytes: number;
}

export interface PublishLogger {
  info: (msg: string, extra?: Record<string, unknown>) => void;
  warn: (msg: string, extra?: Record<string, unknown>) => void;
}

export interface PublishContext {
  account: { id: string; platform: PlatformKey; externalId: string; displayName: string };
  /** Decrypted for the length of this call. Never logged, never persisted. */
  token: string;
  bundle: TokenBundle;
  postType: PostTypeKey;
  /** The variant body with its hashtags already appended. */
  caption: string;
  hashtags: string[];
  media: PreparedMedia[];
  /** The variant's own options: privacy level, cover, page id, … */
  options: Record<string, unknown>;
  /**
   * The code the last attempt or status check left behind. It tells `checkStatus`
   * how far the publish had got.
   */
  lastErrorCode?: string | null;
  log: PublishLogger;
}

export interface AdapterResult {
  state: 'published' | 'processing' | 'failed';
  /** The live post, when the provider gives us one. */
  remoteUrl?: string | null;
  /** Saved to `post_variants.remote_container_id` so a restart can resume. */
  containerId?: string | null;
  /** The provider's own id for the post or upload. */
  providerRef?: string | null;
  errorCode?: string | null;
  /** User-safe: shown as-is in the app. Never a raw provider body. */
  errorMessage?: string | null;
  /** True only for clearly temporary failures (rate limit, 5xx, network). */
  retryable?: boolean;
}

export interface PlatformAdapter {
  key: PlatformKey;
  publish(ctx: PublishContext): Promise<AdapterResult>;
  /**
   * Resolves an outcome the engine could not confirm: a container that was
   * created, a publish call that timed out, a provider still processing.
   */
  checkStatus?(ctx: PublishContext, containerId: string): Promise<AdapterResult>;
}

/** A failed result with nothing provider-specific to say. */
export function failure(
  errorCode: string,
  errorMessage: string,
  retryable = false,
): AdapterResult {
  return { state: 'failed', errorCode, errorMessage, retryable };
}
