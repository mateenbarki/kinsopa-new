import { open } from 'node:fs/promises';
import { TIKTOK_DISCLOSURE_VERSION, formatDuration } from '@kinsopa/shared';
import {
  asNumber,
  asString,
  dataObject,
  isRetryable,
  sleep,
  tiktokRequest,
  uploadBody,
  type ProviderResult,
} from './http.js';
import {
  failure,
  type AdapterResult,
  type PlatformAdapter,
  type PreparedMedia,
  type PublishContext,
} from './types.js';

/**
 * TikTok Content Posting API.
 *
 * Three things make this adapter different from the Meta ones:
 *
 * - **Privacy is never guessed.** TikTok requires an explicit privacy level, and
 *   an unaudited app may only post to `SELF_ONLY`. The level the user chose is
 *   checked against what the creator's account actually offers, and a post that
 *   would silently become private is refused with that explanation instead.
 *   TikTok puts a second condition on an unaudited app — the TikTok account itself
 *   must be private when the post goes out — so its refusal is reported as that,
 *   not as a wrong privacy level the user never chose.
 * - **A disclosure is never inherited.** The two commercial-content toggles were
 *   stored the other way round before `TIKTOK_DISCLOSURE_VERSION`, so a post saved
 *   then is refused until its box is confirmed again.
 * - **The creator's own limits are read first.** `creator_info` carries the
 *   account's maximum video length and which privacy options exist, so a clip
 *   that is too long fails before a byte is uploaded.
 *
 * - **Photos are pulled, not pushed.** TikTok downloads them itself, over HTTPS, without
 *   following redirects, and only from a domain this app has verified in its developer
 *   console. `photo.url` is therefore a link to this API (`/v1/media/relay/…`), never to
 *   the bucket.
 *
 * No watermark is ever added: TikTok's own watermark is applied by TikTok.
 */

const API_URL = 'https://open.tiktokapis.com/v2';
const POLL_INTERVAL_MS = 2_000;
const MAX_POLLS = 30;
const PHOTO_TITLE_LIMIT = 90;
/** A photo post's description is longer than a video title. */
const PHOTO_DESCRIPTION_LIMIT = 4000;
const CAPTION_LIMIT = 2200;

const MIN_CHUNK_BYTES = 5 * 1024 * 1024;
const MAX_CHUNK_BYTES = 64 * 1024 * 1024;
const TARGET_CHUNK_BYTES = 10 * 1024 * 1024;

const MISSING_MEDIA_MESSAGE = 'This post needs a video or photos before it can go to TikTok.';
const PRIVACY_REQUIRED_MESSAGE = 'Choose who can see this TikTok post before publishing.';
/**
 * The post was not private. Only said when that is what was asked for: an unaudited app
 * may post `SELF_ONLY` only.
 */
const UNAUDITED_MESSAGE =
  'TikTok only allows private posts (Only me) until TikTok approves Kinsopa. Choose "Only me" to publish, or wait for approval.';
/**
 * The post *was* private and TikTok still refused it. Its Content Sharing Guidelines
 * put a second condition on an unaudited app: the TikTok account itself must be set to
 * private at the moment of posting. Nothing in this API can change that.
 */
const ACCOUNT_NOT_PRIVATE_MESSAGE =
  'TikTok refused this private post because the app has not been approved by TikTok yet, and an unapproved app may only post from a TikTok account that is set to private. In the TikTok app, set this account to private (Settings and privacy → Privacy → Private account), then publish again. Nothing was posted.';
const PRIVACY_MISMATCH_MESSAGE =
  'TikTok did not accept that audience for this account. Reopen the post, choose one of the audiences TikTok offers, and publish again.';
/**
 * The two commercial-content boxes were stored the other way round before this version,
 * so a stored value cannot be trusted: publishing it would disclose the wrong thing.
 */
const DISCLOSURE_UNCONFIRMED_MESSAGE =
  'TikTok needs to know whether this post is a paid partnership or promotes your own brand, and this post was saved before Kinsopa labelled those two boxes correctly. Open the post, tick the commercial-content box that applies (or leave both empty), and publish again. Nothing was posted.';
const DOMAIN_MESSAGE =
  'TikTok will not fetch photos from Kinsopa until its domain is verified in the TikTok developer console. Nothing was posted.';
const RELAY_NOT_PUBLIC_MESSAGE =
  'TikTok can only fetch photos over public HTTPS, and this server has no such address.';
const UNCONFIRMED_MESSAGE =
  'TikTok did not confirm the publish. Kinsopa will check before trying again.';

interface CreatorInfo {
  username: string | null;
  privacyOptions: string[];
  maxVideoDurationSec: number | null;
}

function creatorInfoFrom(data: Record<string, unknown> | null): CreatorInfo {
  const body = dataObject(data);
  const options = Array.isArray(body.privacy_level_options)
    ? body.privacy_level_options.filter((value): value is string => typeof value === 'string')
    : [];
  return {
    username: asString(body.creator_username),
    privacyOptions: options,
    maxVideoDurationSec: asNumber(body.max_video_post_duration_sec),
  };
}

/** Reads the creator's live posting options. TikTok requires this before any post. */
async function fetchCreatorInfo(ctx: PublishContext): Promise<CreatorInfo | AdapterResult> {
  const result = await tiktokRequest({
    url: `${API_URL}/post/publish/creator_info/query/`,
    method: 'POST',
    token: ctx.token,
    json: {},
  });
  if (!result.ok) return fromProviderError(result, 'TikTok could not read this account.');
  return creatorInfoFrom(result.data);
}

function fromProviderError(
  result: ProviderResult,
  fallback: string,
  requestedPrivacy: string | null = null,
): AdapterResult {
  const code = result.error?.code ?? 'provider_error';
  if (code === 'unaudited_client_can_only_post_to_private_accounts') {
    // TikTok answers this for two different reasons, and the user can only act on the
    // right one: a public post, or a private post from a public TikTok account.
    return requestedPrivacy === 'SELF_ONLY'
      ? failure('tiktok_account_not_private', ACCOUNT_NOT_PRIVATE_MESSAGE, false)
      : failure('unaudited_client_can_only_post_to_private_accounts', UNAUDITED_MESSAGE, false);
  }
  if (code === 'privacy_level_option_mismatch' || code === 'privacy_level_not_allowed') {
    return failure(code, PRIVACY_MISMATCH_MESSAGE, false);
  }
  if (
    code === 'access_token_invalid' ||
    code === 'scope_not_authorized' ||
    code === 'scope_permission_missed'
  ) {
    return failure(code, 'TikTok rejected the connection. Reconnect this account to publish.', false);
  }
  return failure(code, result.error?.message || fallback, isRetryable(result));
}

/** TikTok refuses photo pulls from a domain it has not verified. */
function isDomainProblem(result: ProviderResult): boolean {
  const code = (result.error?.code ?? '').toLowerCase();
  const message = (result.error?.message ?? '').toLowerCase();
  return (
    code.includes('url_ownership') ||
    code.includes('domain') ||
    message.includes('domain') ||
    message.includes('url ownership') ||
    message.includes('verified')
  );
}

/**
 * The privacy level the user chose, checked against what the account offers.
 * Nothing is defaulted and nothing is silently downgraded.
 */
function resolvePrivacy(ctx: PublishContext, creator: CreatorInfo): string | AdapterResult {
  const requested = asString(ctx.options.privacyLevel);
  if (!requested) return failure('privacy_required', PRIVACY_REQUIRED_MESSAGE, false);

  const options = creator.privacyOptions;
  if (options.length > 0 && !options.includes(requested)) {
    if (options.length === 1 && options[0] === 'SELF_ONLY') {
      // The app is unaudited: only private posting exists right now.
      return failure('unaudited_client_can_only_post_to_private_accounts', UNAUDITED_MESSAGE, false);
    }
    return failure(
      'privacy_not_allowed',
      `TikTok does not offer that audience for this account. Choose one of: ${options.join(', ')}.`,
      false,
    );
  }

  return requested;
}

/**
 * TikTok's two commercial-content toggles, from the settings the composer stored.
 * `brand_content_toggle` is a paid partnership with somebody else's business;
 * `brand_organic_toggle` is the user promoting their own brand.
 *
 * A post saved with the old, swapped mapping is refused rather than published with the
 * wrong disclosure: nothing in it says which of the two boxes the user ticked.
 */
function resolveDisclosure(
  options: Record<string, unknown>,
): { brandContent: boolean; brandOrganic: boolean } | AdapterResult {
  const brandContent = options.brandContent === true;
  const brandOrganic = options.brandOrganic === true;
  if (!brandContent && !brandOrganic) return { brandContent, brandOrganic };
  if (options.commercialDisclosureVersion === TIKTOK_DISCLOSURE_VERSION) {
    return { brandContent, brandOrganic };
  }
  return failure('commercial_disclosure_unconfirmed', DISCLOSURE_UNCONFIRMED_MESSAGE, false);
}

function chunkPlan(sizeBytes: number): { chunkSize: number; totalChunks: number } {
  if (sizeBytes <= MAX_CHUNK_BYTES) return { chunkSize: sizeBytes, totalChunks: 1 };
  const chunkSize = Math.min(MAX_CHUNK_BYTES, Math.max(MIN_CHUNK_BYTES, TARGET_CHUNK_BYTES));
  // Rounded down: TikTok wants the remainder added to the last chunk, because on its
  // own it could be smaller than the 5 MB minimum.
  return { chunkSize, totalChunks: Math.floor(sizeBytes / chunkSize) };
}

/** Uploads the file in the chunks the init call declared. */
async function uploadVideo(
  ctx: PublishContext,
  uploadUrl: string,
  media: PreparedMedia,
): Promise<AdapterResult | null> {
  const { chunkSize, totalChunks } = chunkPlan(media.sizeBytes);
  const handle = await open(await media.localFile(), 'r');
  try {
    let offset = 0;
    for (let index = 0; index < totalChunks; index += 1) {
      const last = index === totalChunks - 1;
      const length = last ? media.sizeBytes - offset : chunkSize;
      const buffer = Buffer.alloc(length);
      await handle.read(buffer, 0, length, offset);
      const end = offset + length - 1;

      const uploaded = await uploadBody({
        url: uploadUrl,
        method: 'PUT',
        headers: {
          'content-type': media.mime,
          'content-range': `bytes ${offset}-${end}/${media.sizeBytes}`,
        },
        body: new Uint8Array(buffer),
        timeoutMs: 10 * 60_000,
        errorStyle: 'tiktok',
      });
      if (!uploaded.ok) {
        return fromProviderError(uploaded, 'TikTok could not accept this video.');
      }
      offset += length;
    }
  } finally {
    await handle.close();
  }
  return null;
}

function remoteUrlFor(username: string | null, postIds: unknown): string | null {
  const first = Array.isArray(postIds) ? postIds[0] : undefined;
  const id = asString(first);
  if (!id || !username) return null;
  return `https://www.tiktok.com/@${username}/video/${id}`;
}

interface PublishStatus {
  status: string | null;
  failReason: string | null;
  postIds: unknown;
}

function statusFrom(data: Record<string, unknown> | null): PublishStatus {
  const body = dataObject(data);
  return {
    status: asString(body.status),
    failReason: asString(body.fail_reason),
    postIds: body.publicaly_available_post_id,
  };
}

/** Polls the publish status until TikTok says it is live or failed. */
async function waitForPublish(
  ctx: PublishContext,
  publishId: string,
  username: string | null,
): Promise<AdapterResult> {
  for (let poll = 0; poll < MAX_POLLS; poll += 1) {
    if (poll > 0) await sleep(POLL_INTERVAL_MS);
    const result = await tiktokRequest({
      url: `${API_URL}/post/publish/status/fetch/`,
      method: 'POST',
      token: ctx.token,
      json: { publish_id: publishId },
    });
    if (!result.ok) {
      if (result.unknown) {
        return {
          state: 'processing',
          containerId: publishId,
          errorCode: 'outcome_unknown',
          errorMessage: 'TikTok is still processing this post. Kinsopa will keep checking.',
        };
      }
      return { ...fromProviderError(result, 'TikTok could not confirm this post.'), containerId: publishId };
    }

    const status = statusFrom(result.data);
    if (status.status === 'PUBLISH_COMPLETE') {
      return {
        state: 'published',
        containerId: publishId,
        providerRef: publishId,
        remoteUrl: remoteUrlFor(username, status.postIds),
      };
    }
    if (status.status === 'FAILED') {
      return failure(
        'publish_failed',
        status.failReason
          ? `TikTok rejected this post: ${status.failReason}`
          : 'TikTok rejected this post.',
        false,
      );
    }
  }

  return {
    state: 'processing',
    containerId: publishId,
    errorCode: 'processing',
    errorMessage: 'TikTok is still processing this post. Kinsopa will keep checking.',
  };
}

async function publishVideo(
  ctx: PublishContext,
  creator: CreatorInfo,
  privacy: string,
  disclosure: { brandContent: boolean; brandOrganic: boolean },
  media: PreparedMedia,
): Promise<AdapterResult> {
  if (
    media.durationSec !== null &&
    creator.maxVideoDurationSec !== null &&
    media.durationSec > creator.maxVideoDurationSec
  ) {
    return failure(
      'video_too_long',
      `This clip is ${formatDuration(media.durationSec)}; TikTok allows up to ${formatDuration(
        creator.maxVideoDurationSec,
      )} for this account.`,
      false,
    );
  }

  const { chunkSize, totalChunks } = chunkPlan(media.sizeBytes);
  const coverTimestamp = asNumber(ctx.options.coverTimestampMs);

  const init = await tiktokRequest({
    url: `${API_URL}/post/publish/video/init/`,
    method: 'POST',
    token: ctx.token,
    json: {
      post_info: {
        title: ctx.caption.slice(0, CAPTION_LIMIT),
        privacy_level: privacy,
        disable_comment: ctx.options.disableComment === true,
        disable_duet: ctx.options.disableDuet === true,
        disable_stitch: ctx.options.disableStitch === true,
        ...(coverTimestamp === null ? {} : { video_cover_timestamp_ms: coverTimestamp }),
        brand_content_toggle: disclosure.brandContent,
        brand_organic_toggle: disclosure.brandOrganic,
      },
      source_info: {
        source: 'FILE_UPLOAD',
        video_size: media.sizeBytes,
        chunk_size: chunkSize,
        total_chunk_count: totalChunks,
      },
    },
  });

  const initBody = dataObject(init.data);
  const publishId = asString(initBody.publish_id);
  const uploadUrl = asString(initBody.upload_url);
  if (!init.ok || !publishId || !uploadUrl) {
    return fromProviderError(init, 'TikTok could not start this upload.', privacy);
  }

  const uploadFailure = await uploadVideo(ctx, uploadUrl, media);
  if (uploadFailure) return { ...uploadFailure, containerId: publishId };

  return waitForPublish(ctx, publishId, creator.username);
}

async function publishPhotos(
  ctx: PublishContext,
  creator: CreatorInfo,
  privacy: string,
  disclosure: { brandContent: boolean; brandOrganic: boolean },
): Promise<AdapterResult> {
  const photos = ctx.media.filter((item) => item.kind === 'image');
  if (photos.length === 0) return failure('missing_media', MISSING_MEDIA_MESSAGE, false);
  if (photos.some((photo) => !photo.url.startsWith('https://'))) {
    return failure('media_relay_not_public', RELAY_NOT_PUBLIC_MESSAGE, false);
  }

  const init = await tiktokRequest({
    url: `${API_URL}/post/publish/content/init/`,
    method: 'POST',
    token: ctx.token,
    json: {
      media_type: 'PHOTO',
      // This endpoint also makes drafts, so TikTok refuses a request that does not say which.
      post_mode: 'DIRECT_POST',
      post_info: {
        title: ctx.caption.slice(0, PHOTO_TITLE_LIMIT),
        description: ctx.caption.slice(0, PHOTO_DESCRIPTION_LIMIT),
        privacy_level: privacy,
        disable_comment: ctx.options.disableComment === true,
        // TikTok's photo reference marks both brand toggles required for a direct
        // post, exactly as the video path sends them.
        brand_content_toggle: disclosure.brandContent,
        brand_organic_toggle: disclosure.brandOrganic,
        auto_add_music: true,
      },
      source_info: {
        source: 'PULL_FROM_URL',
        photo_cover_index: 0,
        photo_images: photos.map((photo) => photo.url),
      },
    },
  });

  if (!init.ok && isDomainProblem(init)) {
    return failure('url_ownership_unverified', DOMAIN_MESSAGE, false);
  }

  const initBody = dataObject(init.data);
  const publishId = asString(initBody.publish_id);
  if (!init.ok || !publishId) {
    return fromProviderError(init, 'TikTok could not start this photo post.', privacy);
  }

  return waitForPublish(ctx, publishId, creator.username);
}

async function publish(ctx: PublishContext): Promise<AdapterResult> {
  if (ctx.media.length === 0) {
    return failure('missing_media', MISSING_MEDIA_MESSAGE, false);
  }

  const creator = await fetchCreatorInfo(ctx);
  if ('state' in creator) return creator;

  const privacy = resolvePrivacy(ctx, creator);
  if (typeof privacy !== 'string') return privacy;

  const disclosure = resolveDisclosure(ctx.options);
  if ('state' in disclosure) return disclosure;

  const video = ctx.media.find((item) => item.kind === 'video');
  if (video) return publishVideo(ctx, creator, privacy, disclosure, video);
  return publishPhotos(ctx, creator, privacy, disclosure);
}

async function checkStatus(ctx: PublishContext, containerId: string): Promise<AdapterResult> {
  const result = await tiktokRequest({
    url: `${API_URL}/post/publish/status/fetch/`,
    method: 'POST',
    token: ctx.token,
    json: { publish_id: containerId },
  });
  if (!result.ok) {
    if (result.unknown) {
      return {
        state: 'processing',
        containerId,
        errorCode: 'outcome_unknown',
        errorMessage: 'Kinsopa could not reach TikTok to confirm this post yet.',
      };
    }
    return { ...fromProviderError(result, 'TikTok could not confirm this post.'), containerId };
  }

  const status = statusFrom(result.data);
  if (status.status === 'PUBLISH_COMPLETE') {
    return {
      state: 'published',
      containerId,
      providerRef: containerId,
      remoteUrl: remoteUrlFor(ctx.bundle.extra?.username ?? null, status.postIds),
    };
  }
  if (status.status === 'FAILED') {
    return failure(
      'publish_failed',
      status.failReason
        ? `TikTok rejected this post: ${status.failReason}`
        : 'TikTok rejected this post.',
      false,
    );
  }

  return {
    state: 'processing',
    containerId,
    errorCode: 'processing',
    errorMessage: 'TikTok is still processing this post.',
  };
}

export const tiktokAdapter: PlatformAdapter = {
  key: 'tiktok',
  publish,
  checkStatus,
};

/** Exported for the engine's tests: TikTok's chunking rules, without the network. */
export { chunkPlan as tiktokChunkPlan };

