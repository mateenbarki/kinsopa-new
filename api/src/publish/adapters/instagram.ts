import {
  asNumber,
  asRecord,
  asString,
  dataArray,
  dataObject,
  graphRequest,
  isRetryable,
  sleep,
  type ProviderResult,
} from './http.js';
import { failure, type AdapterResult, type PlatformAdapter, type PublishContext } from './types.js';

/**
 * Instagram content publishing over the Graph API.
 *
 * Kinsopa connects Instagram through the Instagram API with Unified Login and
 * stores a Business Integration System User access token, so calls go to
 * `graph.facebook.com` with the Instagram professional account id in the path.
 * Nothing here touches a Facebook Page: that is the separate Facebook adapter.
 *
 * Publishing is two steps everywhere — create a container, then publish it —
 * and the container is polled until Instagram has fetched and validated the
 * media. The container id is returned to the engine so a publish whose answer we
 * never read can be resolved by `checkStatus` instead of posted twice.
 */

const GRAPH_URL = 'https://graph.facebook.com/v23.0';
const POLL_INTERVAL_MS = 2_000;
const MAX_POLLS = 60;
const MAX_CAROUSEL_ITEMS = 20;

/**
 * Left behind while the container is not ready and `media_publish` has not been
 * called. Only then may a later status check publish it.
 */
const AWAITING_CONTAINER = 'awaiting_container';

const QUOTA_MESSAGE =
  'This Instagram account has used its publishing quota for the last 24 hours. Try again later.';
const UNCONFIRMED_MESSAGE =
  'Instagram did not confirm the publish. Kinsopa will check before trying again.';
const MISSING_MEDIA_MESSAGE = 'This post needs an image or a video before it can go to Instagram.';

function apiGet(
  ctx: PublishContext,
  path: string,
  query: Record<string, string | number | undefined> = {},
): Promise<ProviderResult> {
  return graphRequest({
    url: `${GRAPH_URL}${path}`,
    method: 'GET',
    token: ctx.token,
    tokenIn: 'query',
    query,
  });
}

function apiPost(
  ctx: PublishContext,
  path: string,
  form: Record<string, string | number | boolean | undefined> = {},
): Promise<ProviderResult> {
  return graphRequest({
    url: `${GRAPH_URL}${path}`,
    method: 'POST',
    token: ctx.token,
    tokenIn: 'form',
    form,
  });
}

/** Turns a provider failure into the result the engine stores, in the user's words. */
function fromProviderError(result: ProviderResult, fallback: string): AdapterResult {
  const code = result.error?.code ?? 'provider_error';
  if (code === '190' || code === '102' || code === 'OAuthException') {
    return failure(
      code,
      'Instagram rejected the connection. Reconnect this account to publish.',
      false,
    );
  }
  return failure(code, result.error?.message || fallback, isRetryable(result));
}

interface ContainerState {
  statusCode: string | null;
  /** Instagram's human-readable detail, e.g. `ERROR: media upload failed`. */
  detail: string | null;
}

function containerState(data: Record<string, unknown> | null): ContainerState {
  const body = dataObject(data);
  return {
    statusCode: asString(body.status_code) ?? asString(body.status),
    detail: asString(body.status),
  };
}

/** Instagram's numeric subcode when it puts one in the status text. */
function subcodeOf(detail: string | null): string | null {
  if (!detail) return null;
  const match = /(?:sub)?code[:\s]+(\d+)/i.exec(detail);
  return match?.[1] ?? null;
}

/**
 * The 24-hour publishing quota. A failure to read it never blocks a post — the
 * publish call itself is the authority — but a reached quota fails before any
 * container is created, which is the only way to report it plainly.
 */
async function quotaExceeded(ctx: PublishContext, igId: string): Promise<AdapterResult | null> {
  const result = await apiGet(ctx, `/${igId}/content_publishing_limit`, {
    fields: 'quota_usage,config',
  });
  if (!result.ok) {
    ctx.log.warn('instagram quota check failed', { code: result.error?.code ?? 'unknown' });
    return null;
  }

  const entry = dataArray(result.data)[0];
  if (!entry) return null;
  const usage = asNumber(entry.quota_usage);
  const total = asNumber(asRecord(entry.config).quota_total);
  if (usage === null || total === null || total <= 0) return null;
  if (usage < total) return null;

  return failure('quota_exceeded', QUOTA_MESSAGE, false);
}

/** One media container for a carousel child, a single post or a story. */
async function createContainer(
  ctx: PublishContext,
  igId: string,
): Promise<{ ok: true; containerId: string } | { ok: false; result: AdapterResult }> {
  const media = ctx.media[0];
  if (!media) return { ok: false, result: failure('missing_media', MISSING_MEDIA_MESSAGE, false) };

  if (ctx.postType === 'story') {
    const form: Record<string, string> = { media_type: 'STORIES' };
    if (media.kind === 'video') form.video_url = media.url;
    else form.image_url = media.url;
    // A story never carries a caption.
    const result = await apiPost(ctx, `/${igId}/media`, form);
    const containerId = asString(dataObject(result.data).id);
    if (!result.ok || !containerId) {
      return { ok: false, result: fromProviderError(result, 'Instagram could not create this story.') };
    }
    return { ok: true, containerId };
  }

  if (media.kind === 'video') {
    const form: Record<string, string> = {
      media_type: 'REELS',
      video_url: media.url,
      caption: ctx.caption,
    };
    const coverUrl = asString(ctx.options.coverUrl);
    if (coverUrl) form.cover_url = coverUrl;

    const result = await apiPost(ctx, `/${igId}/media`, form);
    const containerId = asString(dataObject(result.data).id);
    if (!result.ok || !containerId) {
      return {
        ok: false,
        result: fromProviderError(result, 'Instagram could not accept this video.'),
      };
    }
    return { ok: true, containerId };
  }

  if (ctx.media.length === 1) {
    const result = await apiPost(ctx, `/${igId}/media`, {
      image_url: media.url,
      caption: ctx.caption,
    });
    const containerId = asString(dataObject(result.data).id);
    if (!result.ok || !containerId) {
      return {
        ok: false,
        result: fromProviderError(result, 'Instagram could not accept this image.'),
      };
    }
    return { ok: true, containerId };
  }

  // Carousel: one container per child, then a parent that holds their ids.
  const children: string[] = [];
  for (const item of ctx.media.slice(0, MAX_CAROUSEL_ITEMS)) {
    if (item.kind !== 'image') {
      return {
        ok: false,
        result: failure('mixed_media', 'Instagram carousels take images only.', false),
      };
    }
    const child = await apiPost(ctx, `/${igId}/media`, {
      image_url: item.url,
      is_carousel_item: 'true',
    });
    const childId = asString(dataObject(child.data).id);
    if (!child.ok || !childId) {
      return {
        ok: false,
        result: fromProviderError(child, 'Instagram could not accept one of these images.'),
      };
    }
    children.push(childId);
  }

  const parent = await apiPost(ctx, `/${igId}/media`, {
    media_type: 'CAROUSEL',
    children: children.join(','),
    caption: ctx.caption,
  });
  const containerId = asString(dataObject(parent.data).id);
  if (!parent.ok || !containerId) {
    return {
      ok: false,
      result: fromProviderError(parent, 'Instagram could not assemble this carousel.'),
    };
  }
  return { ok: true, containerId };
}

/** Waits until Instagram has finished fetching and validating the container. */
async function waitForContainer(
  ctx: PublishContext,
  containerId: string,
): Promise<AdapterResult | null> {
  for (let poll = 0; poll < MAX_POLLS; poll += 1) {
    if (poll > 0) await sleep(POLL_INTERVAL_MS);
    const result = await apiGet(ctx, `/${containerId}`, { fields: 'status_code,status' });
    if (!result.ok) {
      // A network blip while polling is not a failed post: the container exists.
      if (result.unknown) {
        return {
          state: 'processing',
          containerId,
          errorCode: AWAITING_CONTAINER,
          errorMessage: 'Instagram is still preparing this media. Kinsopa will keep checking.',
        };
      }
      return fromProviderError(result, 'Instagram could not prepare this media.');
    }

    const state = containerState(result.data);
    if (state.statusCode === 'FINISHED') return null;
    if (state.statusCode === 'ERROR' || state.statusCode === 'EXPIRED') {
      return failure(
        subcodeOf(state.detail) ?? state.statusCode,
        state.statusCode === 'EXPIRED'
          ? 'Instagram expired this upload before it finished. Try again.'
          : 'Instagram could not process this media. Try a different file.',
        false,
      );
    }
  }

  return {
    state: 'processing',
    containerId,
    errorCode: AWAITING_CONTAINER,
    errorMessage: 'Instagram is still preparing this media. Kinsopa will keep checking.',
  };
}

async function permalinkFor(ctx: PublishContext, mediaId: string): Promise<string | null> {
  const result = await apiGet(ctx, `/${mediaId}`, { fields: 'permalink' });
  if (!result.ok) return null;
  return asString(dataObject(result.data).permalink);
}

async function publish(ctx: PublishContext): Promise<AdapterResult> {
  const igId = ctx.account.externalId;
  if (!igId) {
    return failure(
      'missing_account_id',
      'This Instagram account is missing its id. Reconnect it.',
      false,
    );
  }

  const quota = await quotaExceeded(ctx, igId);
  if (quota) return quota;

  const created = await createContainer(ctx, igId);
  if (!created.ok) return created.result;

  const notReady = await waitForContainer(ctx, created.containerId);
  if (notReady) return notReady;

  return publishContainer(ctx, igId, created.containerId);
}

/** The second step: makes a finished container a live post. */
async function publishContainer(
  ctx: PublishContext,
  igId: string,
  containerId: string,
): Promise<AdapterResult> {
  const published = await apiPost(ctx, `/${igId}/media_publish`, {
    creation_id: containerId,
  });

  if (published.unknown) {
    // The post may exist. Keep the container id and let checkStatus resolve it.
    return {
      state: 'processing',
      containerId,
      errorCode: 'outcome_unknown',
      errorMessage: UNCONFIRMED_MESSAGE,
    };
  }

  const mediaId = asString(dataObject(published.data).id);
  if (!published.ok || !mediaId) {
    const failed = fromProviderError(published, 'Instagram rejected this post.');
    return { ...failed, containerId };
  }

  return {
    state: 'published',
    containerId,
    providerRef: mediaId,
    remoteUrl: await permalinkFor(ctx, mediaId),
  };
}

async function checkStatus(ctx: PublishContext, containerId: string): Promise<AdapterResult> {
  const result = await apiGet(ctx, `/${containerId}`, { fields: 'status_code,status' });
  if (!result.ok) {
    if (result.unknown) {
      return {
        state: 'processing',
        containerId,
        errorCode: ctx.lastErrorCode === AWAITING_CONTAINER ? AWAITING_CONTAINER : 'outcome_unknown',
        errorMessage: 'Kinsopa could not reach Instagram to confirm this post yet.',
      };
    }
    return { ...fromProviderError(result, 'Instagram could not confirm this post.'), containerId };
  }

  const state = containerState(result.data);
  if (state.statusCode === 'ERROR' || state.statusCode === 'EXPIRED') {
    return failure(
      subcodeOf(state.detail) ?? state.statusCode,
      state.statusCode === 'EXPIRED'
        ? 'Instagram expired this upload before it finished. Try again.'
        : 'Instagram could not process this media. Try a different file.',
      false,
    );
  }

  // Instagram itself says the post is live: the call whose answer was lost worked.
  if (state.statusCode === 'PUBLISHED') {
    return { state: 'published', containerId, providerRef: containerId, remoteUrl: null };
  }

  const neverPublished = ctx.lastErrorCode === AWAITING_CONTAINER;
  if (state.statusCode === 'FINISHED' && neverPublished) {
    return publishContainer(ctx, ctx.account.externalId, containerId);
  }

  if (state.statusCode === 'FINISHED') {
    // The container is ready but a publish call was made and not confirmed: another
    // one could double-post if the first did land, so a person decides.
    return {
      state: 'processing',
      containerId,
      errorCode: 'awaiting_confirmation',
      errorMessage:
        'Instagram accepted the media but did not confirm the post. Check the account before trying again.',
    };
  }

  return {
    state: 'processing',
    containerId,
    errorCode: neverPublished ? AWAITING_CONTAINER : 'processing',
    errorMessage: 'Instagram is still preparing this media.',
  };
}

export const instagramAdapter: PlatformAdapter = {
  key: 'instagram',
  publish,
  checkStatus,
};
