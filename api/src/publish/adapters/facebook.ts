import { FACEBOOK_LOGIN_TYPE } from '../../services/oauth.js';
import {
  asRecord,
  asString,
  dataObject,
  fileBlob,
  graphRequest,
  isRetryable,
  scrub,
  sleep,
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
 * Facebook Pages.
 *
 * The stored credential is a Business Integration System User access token. It can
 * read the Pages the client assigned to it, but only the Page itself may write to the
 * Page: sent to `/photos` or `/videos`, it is answered with "(#200) … publish_actions
 * are not available", a permission that no longer exists. So every publish first reads
 * the Page's own token (`asPage`) and uses that one. It is never stored.
 *
 * Every path here publishes the stored file as it is — the aspect ratio, length and
 * format were decided before this code ran, so nothing is trimmed, cropped or
 * re-encoded on the way out.
 *
 * Reels and video stories take three calls, all of them POST, and a GET to follow up
 * (developers.facebook.com/documentation/video-api/guides/reels-publishing and
 * …/video-api/page-stories-api):
 *
 *   POST graph.facebook.com/<page>/video_reels      upload_phase=start → video_id, upload_url
 *   POST rupload.facebook.com/video-upload/<video>  the bytes, with offset and file_size
 *   POST graph.facebook.com/<page>/video_reels      upload_phase=finish, video_state=PUBLISHED
 *   GET  graph.facebook.com/<video>?fields=status
 */

const GRAPH_URL = 'https://graph.facebook.com/v23.0';
const VIDEO_GRAPH_URL = 'https://graph-video.facebook.com/v23.0';
const POLL_INTERVAL_MS = 2_000;
const MAX_POLLS = 30;
/** Facebook Reels: vertical and short. Longer or wider video goes to the feed. */
const REEL_MAX_DURATION_SEC = 90;
const REEL_RATIO = 9 / 16;
const REEL_RATIO_TOLERANCE = 0.06;

const MISSING_MEDIA_MESSAGE = 'This post needs a file before it can go to Facebook.';
const PERSONAL_PROFILE_MESSAGE =
  'This is a personal profile. Facebook only lets apps post to a Facebook Page: connect a Page instead.';
const NO_PAGE_TOKEN_MESSAGE =
  'Facebook did not let Kinsopa post as this Page. Reconnect Facebook, choose this Page and allow Kinsopa to create content on it.';
const UNCONFIRMED_MESSAGE =
  'Facebook did not confirm the publish. Kinsopa will check before trying again.';

function pageIdFor(ctx: PublishContext): string {
  const fromBundle = ctx.bundle.extra?.pageId;
  if (fromBundle) return fromBundle;
  return ctx.account.externalId;
}

/** Names the call Facebook refused: several make up one post, and the post keeps only the error. */
function logRefusal(ctx: PublishContext, path: string, result: ProviderResult): ProviderResult {
  if (!result.ok) {
    const { code, subcode, traceId } = result.error ?? {};
    ctx.log.warn('publish.facebook_refused', { path, status: result.status, code, subcode, traceId });
  }
  return result;
}

async function graph(
  ctx: PublishContext,
  path: string,
  options: {
    method?: 'GET' | 'POST';
    form?: Record<string, string | number | boolean | undefined>;
    query?: Record<string, string | number | undefined>;
    base?: string;
  } = {},
): Promise<ProviderResult> {
  const result = await graphRequest({
    url: `${options.base ?? GRAPH_URL}${path}`,
    method: options.method ?? 'POST',
    token: ctx.token,
    // A lookup carries its token in the query: a GET with a form body is refused by
    // `fetch` itself, and would read as Facebook never answering.
    tokenIn: options.query ? 'none' : 'form',
    ...(options.form ? { form: options.form } : {}),
    ...(options.query ? { query: { ...options.query, access_token: ctx.token } } : {}),
  });
  return logRefusal(ctx, path, result);
}

/**
 * The same context, holding the Page's own token instead of the stored one. Accounts
 * from the retired user-token flow already store a Page token.
 */
async function asPage(
  ctx: PublishContext,
  pageId: string,
): Promise<PublishContext | AdapterResult> {
  if (ctx.bundle.extra?.loginType !== FACEBOOK_LOGIN_TYPE) return ctx;

  const result = await graph(ctx, `/${pageId}`, {
    method: 'GET',
    query: { fields: 'access_token' },
  });
  if (!result.ok) {
    if (result.error?.message.includes('node type (User)')) {
      return failure('personal_profile_unsupported', PERSONAL_PROFILE_MESSAGE, false);
    }
    return fromProviderError(result, 'Facebook could not open this Page.');
  }
  const token = asString(result.data?.access_token);
  if (!token) return failure('page_token_unavailable', NO_PAGE_TOKEN_MESSAGE, false);
  return { ...ctx, token };
}

function fromProviderError(result: ProviderResult, fallback: string): AdapterResult {
  const code = result.error?.code ?? 'provider_error';
  if (code === '190' || code === '102' || code === 'OAuthException') {
    return failure(code, 'Facebook rejected the connection. Reconnect this account to publish.', false);
  }
  return failure(code, result.error?.message || fallback, isRetryable(result));
}

/** `pageId_postId` → the live post; anything else falls back to the Page. */
function postPermalink(pageId: string, id: string | null): string | null {
  if (!id) return null;
  const [maybePage, maybePost] = id.split('_');
  if (maybePage && maybePost) return `https://www.facebook.com/${maybePage}/posts/${maybePost}`;
  return `https://www.facebook.com/${pageId}/posts/${id}`;
}

function isVerticalReel(media: PreparedMedia): boolean {
  if (!media.width || !media.height) return false;
  const ratio = media.width / media.height;
  if (Math.abs(ratio - REEL_RATIO) > REEL_RATIO_TOLERANCE) return false;
  return media.durationSec === null || media.durationSec <= REEL_MAX_DURATION_SEC;
}

/**
 * What `status` says about a video. A Reel or a story goes through an uploading, a
 * processing and a publishing phase, and only the last one says that it is live: it has a
 * permalink, and may read `ready`, before that. An error is reported on the phase it
 * happened in, while `video_status` can still say `processing`.
 */
function videoState(data: Record<string, unknown> | null): {
  outcome: 'live' | 'failed' | 'processing';
  /** Facebook's own explanation of a failure. */
  reason: string | null;
  permalink: string | null;
} {
  const body = dataObject(data);
  const permalink = asString(body.permalink_url);
  const status = asRecord(body.status);
  const overall = asString(status.video_status) ?? asString(body.status);
  const publishing = asRecord(status.publishing_phase);
  const phases = [asRecord(status.uploading_phase), asRecord(status.processing_phase), publishing];

  const broken = phases.find((phase) => phase.error || phase.status === 'error');
  if (broken || overall === 'error' || overall === 'expired' || overall === 'upload_failed') {
    return { outcome: 'failed', reason: asString(asRecord(broken?.error).message), permalink };
  }
  const live =
    Object.keys(publishing).length > 0
      ? publishing.publish_status === 'published' && publishing.status !== 'not_started'
      : overall === 'ready' || (overall === null && permalink !== null);
  return { outcome: live ? 'live' : 'processing', reason: null, permalink };
}

function processingFailed(reason: string | null): AdapterResult {
  return failure(
    'video_processing_failed',
    reason
      ? `Facebook could not process this video: ${scrub(reason)}`
      : 'Facebook could not process this video. Try another file.',
    false,
  );
}

/** Polls a video until Facebook has finished processing it. */
async function waitForVideo(
  ctx: PublishContext,
  videoId: string,
): Promise<{ permalink: string | null } | AdapterResult> {
  for (let poll = 0; poll < MAX_POLLS; poll += 1) {
    if (poll > 0) await sleep(POLL_INTERVAL_MS);
    const result = await graph(ctx, `/${videoId}`, {
      method: 'GET',
      query: { fields: 'status,permalink_url' },
    });
    if (!result.ok) {
      if (result.unknown) {
        return {
          state: 'processing',
          containerId: videoId,
          errorCode: 'outcome_unknown',
          errorMessage: 'Facebook is still processing this video. Kinsopa will keep checking.',
        };
      }
      return fromProviderError(result, 'Facebook could not process this video.');
    }
    const state = videoState(result.data);
    if (state.outcome === 'failed') return processingFailed(state.reason);
    if (state.outcome === 'live') return { permalink: state.permalink };
  }

  return {
    state: 'processing',
    containerId: videoId,
    errorCode: 'processing',
    errorMessage: 'Facebook is still processing this video. Kinsopa will keep checking.',
  };
}

/** Sends the whole file to the upload URL the start call returned. */
async function uploadBytes(ctx: PublishContext, url: string, media: PreparedMedia): Promise<AdapterResult | null> {
  const body = await fileBlob(await media.localFile(), media.mime);
  const uploaded = await uploadBody({
    url,
    method: 'POST',
    headers: {
      authorization: `OAuth ${ctx.token}`,
      offset: '0',
      file_size: String(media.sizeBytes),
      'content-type': 'application/octet-stream',
    },
    body,
  });
  if (uploaded.ok) return null;
  // A refused upload is a real failure; a silent one is not — the upload is
  // resumable and nothing has been published yet.
  return fromProviderError(uploaded, 'Facebook could not accept this file.');
}

async function publishText(ctx: PublishContext, pageId: string): Promise<AdapterResult> {
  const result = await graph(ctx, `/${pageId}/feed`, { form: { message: ctx.caption } });
  const id = asString(dataObject(result.data).id);
  if (result.unknown) {
    // The post may be live: never retry it, a person checks the Page.
    return failure('outcome_unknown', UNCONFIRMED_MESSAGE, false);
  }
  if (!result.ok || !id) {
    return fromProviderError(result, 'Facebook rejected this post.');
  }
  return { state: 'published', providerRef: id, remoteUrl: postPermalink(pageId, id) };
}

async function publishImages(ctx: PublishContext, pageId: string): Promise<AdapterResult> {
  const images = ctx.media.filter((item) => item.kind === 'image');
  if (images.length === 0) return failure('missing_media', MISSING_MEDIA_MESSAGE, false);

  if (images.length === 1) {
    const single = images[0]!;
    const result = await graph(ctx, `/${pageId}/photos`, {
      form: { url: single.url, caption: ctx.caption, published: 'true' },
    });
    const body = dataObject(result.data);
    const id = asString(body.id);
    if (result.unknown) {
      return failure('outcome_unknown', UNCONFIRMED_MESSAGE, false);
    }
    if (!result.ok || !id) {
      return fromProviderError(result, 'Facebook rejected this image.');
    }
    return {
      state: 'published',
      providerRef: id,
      remoteUrl: postPermalink(pageId, asString(body.post_id) ?? id),
    };
  }

  // Up to 10 images: each is uploaded unpublished, then attached to one feed post.
  const mediaIds: string[] = [];
  for (const image of images.slice(0, 10)) {
    const uploaded = await graph(ctx, `/${pageId}/photos`, {
      form: { url: image.url, published: 'false' },
    });
    const id = asString(dataObject(uploaded.data).id);
    if (!uploaded.ok || !id) {
      return fromProviderError(uploaded, 'Facebook rejected one of these images.');
    }
    mediaIds.push(id);
  }

  const form: Record<string, string> = { message: ctx.caption };
  mediaIds.forEach((id, index) => {
    form[`attached_media[${index}]`] = JSON.stringify({ media_fbid: id });
  });

  const result = await graph(ctx, `/${pageId}/feed`, { form });
  const id = asString(dataObject(result.data).id);
  if (result.unknown) {
    return failure('outcome_unknown', UNCONFIRMED_MESSAGE, false);
  }
  if (!result.ok || !id) {
    return fromProviderError(result, 'Facebook rejected this post.');
  }
  return { state: 'published', providerRef: id, remoteUrl: postPermalink(pageId, id) };
}

async function publishReel(
  ctx: PublishContext,
  pageId: string,
  media: PreparedMedia,
): Promise<AdapterResult> {
  const start = await graph(ctx, `/${pageId}/video_reels`, {
    form: { upload_phase: 'start' },
  });
  const startBody = dataObject(start.data);
  const videoId = asString(startBody.video_id);
  const uploadUrl = asString(startBody.upload_url);
  if (!start.ok || !videoId || !uploadUrl) {
    return fromProviderError(start, 'Facebook could not start this reel.');
  }

  const uploadFailure = await uploadBytes(ctx, uploadUrl, media);
  if (uploadFailure) return { ...uploadFailure, containerId: videoId };

  const finish = await graph(ctx, `/${pageId}/video_reels`, {
    form: {
      upload_phase: 'finish',
      video_id: videoId,
      video_state: 'PUBLISHED',
      description: ctx.caption,
    },
  });
  if (finish.unknown) {
    return {
      state: 'processing',
      containerId: videoId,
      errorCode: 'outcome_unknown',
      errorMessage: UNCONFIRMED_MESSAGE,
    };
  }
  if (!finish.ok) {
    return { ...fromProviderError(finish, 'Facebook rejected this reel.'), containerId: videoId };
  }

  const ready = await waitForVideo(ctx, videoId);
  if ('state' in ready) return ready;
  return {
    state: 'published',
    containerId: videoId,
    providerRef: videoId,
    remoteUrl: ready.permalink ?? `https://www.facebook.com/reel/${videoId}`,
  };
}

async function publishVideo(
  ctx: PublishContext,
  pageId: string,
  media: PreparedMedia,
): Promise<AdapterResult> {
  if (isVerticalReel(media)) return publishReel(ctx, pageId, media);

  const form = new FormData();
  form.append('access_token', ctx.token);
  form.append('description', ctx.caption);
  const firstLine = ctx.caption.split('\n')[0]?.trim();
  if (firstLine) form.append('title', firstLine.slice(0, 200));
  form.append('source', await fileBlob(await media.localFile(), media.mime), 'upload.mp4');

  const result = await graphRequest({
    url: `${VIDEO_GRAPH_URL}/${pageId}/videos`,
    method: 'POST',
    body: form,
    timeoutMs: 10 * 60_000,
  });
  logRefusal(ctx, `/${pageId}/videos`, result);
  const videoId = asString(dataObject(result.data).id);
  if (result.unknown) {
    // Nothing came back and no id is known: the post may or may not exist.
    return {
      state: 'processing',
      errorCode: 'outcome_unknown',
      errorMessage: UNCONFIRMED_MESSAGE,
    };
  }
  if (!result.ok || !videoId) {
    return fromProviderError(result, 'Facebook rejected this video.');
  }

  const ready = await waitForVideo(ctx, videoId);
  if ('state' in ready) return ready;
  return {
    state: 'published',
    containerId: videoId,
    providerRef: videoId,
    remoteUrl: ready.permalink ?? `https://www.facebook.com/${pageId}/videos/${videoId}`,
  };
}

async function publishStory(ctx: PublishContext, pageId: string): Promise<AdapterResult> {
  const media = ctx.media[0];
  if (!media) return failure('missing_media', MISSING_MEDIA_MESSAGE, false);

  if (media.kind === 'image') {
    const uploaded = await graph(ctx, `/${pageId}/photos`, {
      form: { url: media.url, published: 'false' },
    });
    const photoId = asString(dataObject(uploaded.data).id);
    if (!uploaded.ok || !photoId) {
      return fromProviderError(uploaded, 'Facebook rejected this image.');
    }

    const story = await graph(ctx, `/${pageId}/photo_stories`, {
      form: { photo_id: photoId },
    });
    const storyId = asString(dataObject(story.data).post_id) ?? photoId;
    if (story.unknown) {
      return {
        state: 'processing',
        containerId: photoId,
        errorCode: 'outcome_unknown',
        errorMessage: UNCONFIRMED_MESSAGE,
      };
    }
    if (!story.ok) {
      return fromProviderError(story, 'Facebook rejected this story.');
    }
    return { state: 'published', containerId: photoId, providerRef: storyId, remoteUrl: null };
  }

  const start = await graph(ctx, `/${pageId}/video_stories`, {
    form: { upload_phase: 'start' },
  });
  const startBody = dataObject(start.data);
  const videoId = asString(startBody.video_id);
  const uploadUrl = asString(startBody.upload_url);
  if (!start.ok || !videoId || !uploadUrl) {
    return fromProviderError(start, 'Facebook could not start this story.');
  }

  const uploadFailure = await uploadBytes(ctx, uploadUrl, media);
  if (uploadFailure) return { ...uploadFailure, containerId: videoId };

  const finish = await graph(ctx, `/${pageId}/video_stories`, {
    form: { upload_phase: 'finish', video_id: videoId, video_state: 'PUBLISHED' },
  });
  if (finish.unknown) {
    return {
      state: 'processing',
      containerId: videoId,
      errorCode: 'outcome_unknown',
      errorMessage: UNCONFIRMED_MESSAGE,
    };
  }
  if (!finish.ok) {
    return { ...fromProviderError(finish, 'Facebook rejected this story.'), containerId: videoId };
  }

  const ready = await waitForVideo(ctx, videoId);
  if ('state' in ready) return ready;
  return { state: 'published', containerId: videoId, providerRef: videoId, remoteUrl: null };
}

async function publish(stored: PublishContext): Promise<AdapterResult> {
  const pageId = pageIdFor(stored);
  if (!pageId) {
    return failure('missing_page_id', 'This Facebook Page is missing its id. Reconnect it.', false);
  }

  const ctx = await asPage(stored, pageId);
  if ('state' in ctx) return ctx;

  if (ctx.postType === 'story') return publishStory(ctx, pageId);

  const video = ctx.media.find((item) => item.kind === 'video');
  if (video) return publishVideo(ctx, pageId, video);

  if (ctx.media.length === 0) {
    // Text-only: a Page post with no media.
    return publishText(ctx, pageId);
  }

  return publishImages(ctx, pageId);
}

async function checkStatus(stored: PublishContext, containerId: string): Promise<AdapterResult> {
  const ctx = await asPage(stored, pageIdFor(stored));
  if ('state' in ctx) {
    // This says nothing about the video, which may be live: failing it invites a second post.
    return {
      state: 'processing',
      containerId,
      errorCode: 'outcome_unknown',
      errorMessage: 'Kinsopa could not reach Facebook to confirm this post yet.',
    };
  }

  const result = await graph(ctx, `/${containerId}`, {
    method: 'GET',
    query: { fields: 'status,permalink_url' },
  });
  if (!result.ok) {
    if (result.unknown) {
      return {
        state: 'processing',
        containerId,
        errorCode: 'outcome_unknown',
        errorMessage: 'Kinsopa could not reach Facebook to confirm this post yet.',
      };
    }
    return { ...fromProviderError(result, 'Facebook could not confirm this post.'), containerId };
  }

  const state = videoState(result.data);
  if (state.outcome === 'failed') return processingFailed(state.reason);
  if (state.outcome === 'live') {
    return {
      state: 'published',
      containerId,
      providerRef: containerId,
      remoteUrl: state.permalink,
    };
  }

  return {
    state: 'processing',
    containerId,
    errorCode: 'processing',
    errorMessage: 'Facebook is still processing this video.',
  };
}

export const facebookAdapter: PlatformAdapter = {
  key: 'facebook',
  publish,
  checkStatus,
};

/** Exported for the engine's tests: how a video is routed to Reels or the feed. */
export function facebookVideoRoute(media: PreparedMedia): 'reel' | 'video' {
  return isVerticalReel(media) ? 'reel' : 'video';
}
