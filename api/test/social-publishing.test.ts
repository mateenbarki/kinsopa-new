/**
 * What really goes over the wire to Facebook and TikTok.
 *
 * The providers are fakes that enforce the documented contract and answer a broken
 * request the way production did. They prove the shape of Kinsopa's requests, not that
 * Meta or TikTok accept them: only a post from a real account can show that.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { facebookAdapter } from '../src/publish/adapters/facebook.js';
import { tiktokAdapter } from '../src/publish/adapters/tiktok.js';
import type { PreparedMedia, PublishContext } from '../src/publish/adapters/types.js';

interface Call {
  method: string;
  url: URL;
  headers: Headers;
  /** Text bodies only; a multipart body is read into `form`. */
  body: string;
  form: URLSearchParams;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** Replaces `fetch` and records each request as it would have been sent. */
function provider(answer: (call: Call) => Response): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const request = new Request(url, init);
    const form = new URLSearchParams();
    let body = '';
    if (init.body instanceof FormData) {
      for (const [key, value] of init.body) if (typeof value === 'string') form.set(key, value);
    } else if (request.method !== 'GET') {
      body = await request.text();
      if (request.headers.get('content-type')?.includes('urlencoded')) {
        new URLSearchParams(body).forEach((value, key) => form.set(key, value));
      }
    }
    const call = { method: request.method, url: new URL(url), headers: request.headers, body, form };
    calls.push(call);
    return answer(call);
  });
  return calls;
}

let dir = '';
let file = '';
beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'kinsopa-social-'));
  file = path.join(dir, 'clip.mp4');
  await writeFile(file, 'the whole clip');
});
afterAll(() => rm(dir, { recursive: true, force: true }));
afterEach(() => {
  vi.unstubAllGlobals();
});

const photo = (name: string): PreparedMedia => ({
  kind: 'image', url: `https://api.kinsopa.test/v1/media/relay/${name}`, localFile: async () => file,
  mime: 'image/jpeg', width: 1080, height: 1350, durationSec: null, sizeBytes: 14,
});
const clip = (width: number, height: number): PreparedMedia => ({
  kind: 'video', url: 'https://r2.example/clip', localFile: async () => file,
  mime: 'video/mp4', width, height, durationSec: 20, sizeBytes: 14,
});

describe('publishing to a Facebook Page', () => {
  const SYSTEM_USER_TOKEN = 'system-user-token';
  const PAGE_TOKEN = 'page-token';
  const PUBLISH_ACTIONS =
    '(#200) The permission(s) publish_actions are not available. It has been deprecated.';
  const UPLOAD = 'https://rupload.facebook.com/video-upload/v23.0/video-9';

  const context = (media: PreparedMedia[], postType = 'image'): PublishContext =>
    ({
      account: { id: 'a', platform: 'facebook', externalId: 'page-1', displayName: 'Page' },
      token: SYSTEM_USER_TOKEN,
      bundle: {
        accessToken: SYSTEM_USER_TOKEN,
        extra: { pageId: 'page-1', loginType: 'facebook-unified' },
      },
      postType, caption: 'Hello', hashtags: [], media, options: {},
      log: { info: () => undefined, warn: () => undefined },
    }) as unknown as PublishContext;

  const tokenOf = (call: Call) =>
    call.headers.get('authorization')?.replace('OAuth ', '') ??
    call.form.get('access_token') ??
    call.url.searchParams.get('access_token');
  const isTokenLookup = (call: Call) =>
    call.method === 'GET' && call.url.searchParams.get('fields') === 'access_token';

  /** Graph: only the Page itself may write to the Page. */
  function graph(lookup: () => Response = () => json({ access_token: PAGE_TOKEN, id: 'page-1' })) {
    return provider((call) => {
      if (isTokenLookup(call)) return lookup();
      if (tokenOf(call) !== PAGE_TOKEN) {
        return json({ error: { message: PUBLISH_ACTIONS, type: 'OAuthException', code: 200 } }, 403);
      }
      if (call.url.href.startsWith(UPLOAD)) return json({ success: true });
      if (call.method === 'GET') return json({ status: { video_status: 'ready' } });
      if (call.form.get('upload_phase') === 'start') {
        return json({ video_id: 'video-9', upload_url: UPLOAD });
      }
      return json({ id: 'page-1_77', post_id: 'page-1_77' });
    });
  }

  it('asks for the Page token with the stored token, and never publishes with the stored one', async () => {
    const calls = graph();
    expect(await facebookAdapter.publish(context([photo('1')]))).toMatchObject({
      state: 'published',
      remoteUrl: 'https://www.facebook.com/page-1/posts/77',
    });

    const [lookup, post] = calls;
    expect(calls).toHaveLength(2);
    expect(lookup!.url.pathname).toBe('/v23.0/page-1');
    expect(tokenOf(lookup!)).toBe(SYSTEM_USER_TOKEN);
    expect(`${post!.method} ${post!.url.pathname}`).toBe('POST /v23.0/page-1/photos');
    expect(Object.fromEntries(post!.form)).toEqual({
      url: 'https://api.kinsopa.test/v1/media/relay/1',
      caption: 'Hello',
      published: 'true',
      access_token: PAGE_TOKEN,
    });
  });

  it('keeps two Pages of one user apart, each with its own Page token', async () => {
    const writes: { path: string; token: string | null }[] = [];
    const calls = provider((call) => {
      if (isTokenLookup(call)) {
        const page = call.url.pathname.split('/').pop()!;
        return json({ access_token: `page-token-${page}`, id: page });
      }
      writes.push({ path: call.url.pathname, token: tokenOf(call) });
      return json({ id: 'photo-1', post_id: '1001' });
    });

    const second = context([photo('1')]);
    second.account = { ...second.account, id: 'b', externalId: 'page-2' };
    second.token = 'system-user-token-2';
    second.bundle = {
      accessToken: 'system-user-token-2',
      extra: { pageId: 'page-2', loginType: 'facebook-unified' },
    };

    expect((await facebookAdapter.publish(context([photo('1')]))).state).toBe('published');
    expect((await facebookAdapter.publish(second)).state).toBe('published');

    // Each Page is opened with its own account's stored token …
    expect(calls.filter(isTokenLookup).map((call) => [call.url.pathname, tokenOf(call)])).toEqual([
      ['/v23.0/page-1', 'system-user-token'],
      ['/v23.0/page-2', 'system-user-token-2'],
    ]);
    // … and only ever written to with the token that Page returned.
    expect(writes).toEqual([
      { path: '/v23.0/page-1/photos', token: 'page-token-page-1' },
      { path: '/v23.0/page-2/photos', token: 'page-token-page-2' },
    ]);
  });

  it.each([
    ['text', [], 'text', ['/page-1/feed']],
    ['several photos', [photo('1'), photo('2')], 'image', ['/page-1/photos', '/page-1/photos', '/page-1/feed']],
    ['a wide video', [clip(1920, 1080)], 'video', ['/page-1/videos']],
    ['a Reel', [clip(1080, 1920)], 'video', ['/page-1/video_reels', '/video-9', '/page-1/video_reels']],
    ['a photo story', [photo('1')], 'story', ['/page-1/photos', '/page-1/photo_stories']],
    ['a video story', [clip(1080, 1920)], 'story', ['/page-1/video_stories', '/video-9', '/page-1/video_stories']],
  ] as const)('publishes %s as the Page, on its own endpoint', async (_name, media, postType, paths) => {
    const calls = graph();
    expect((await facebookAdapter.publish(context([...media], postType))).state).toBe('published');

    const writes = calls.filter((call) => call.method === 'POST');
    expect(writes.map((call) => call.url.pathname.replace(/^.*\/v23\.0/, ''))).toEqual(paths);
    for (const call of calls.filter((item) => !isTokenLookup(item))) {
      expect(tokenOf(call)).toBe(PAGE_TOKEN);
    }
  });

  it('uses a stored Page token as it is', async () => {
    const calls = graph();
    const ctx = context([photo('1')]);
    ctx.token = PAGE_TOKEN;
    ctx.bundle = { accessToken: PAGE_TOKEN, extra: { pageId: 'page-1' } };
    expect((await facebookAdapter.publish(ctx)).state).toBe('published');
    expect(calls.some(isTokenLookup)).toBe(false);
  });

  it('refuses a personal profile and sends nothing to it', async () => {
    const calls = graph(() =>
      json({
        error: {
          message: '(#100) Tried accessing nonexisting field (access_token) on node type (User)',
          type: 'OAuthException',
          code: 100,
        },
      }, 400),
    );
    const result = await facebookAdapter.publish(context([photo('1')]));
    expect(result).toMatchObject({
      state: 'failed', errorCode: 'personal_profile_unsupported', retryable: false,
    });
    expect(result.errorMessage).toContain('Facebook Page');
    expect(calls).toHaveLength(1);
  });

  it('says so when Facebook gives no Page token, instead of publishing with another one', async () => {
    const calls = graph(() => json({ id: 'page-1' }));
    expect(await facebookAdapter.publish(context([photo('1')]))).toMatchObject({
      state: 'failed', errorCode: 'page_token_unavailable', retryable: false,
    });
    expect(calls).toHaveLength(1);
  });

  it('tries again later when the Page token could not be read for now', async () => {
    graph(() => json({ error: { message: 'Service unavailable', code: 2 } }, 503));
    expect(await facebookAdapter.publish(context([photo('1')]))).toMatchObject({
      state: 'failed', errorCode: '2', retryable: true,
    });
  });

  it('checks a video as the Page, and never fails it because of the token lookup', async () => {
    const calls = graph();
    expect((await facebookAdapter.checkStatus!(context([]), 'video-9')).state).toBe('published');
    expect(tokenOf(calls.at(-1)!)).toBe(PAGE_TOKEN);

    graph(() => json({ id: 'page-1' }));
    expect(await facebookAdapter.checkStatus!(context([]), 'video-9')).toMatchObject({
      state: 'processing', containerId: 'video-9',
    });
  });

  it('passes on what Facebook said about a refused post', async () => {
    provider((call) =>
      isTokenLookup(call)
        ? json({ access_token: PAGE_TOKEN })
        : json({
            error: { message: '(#324) Missing or invalid image file', code: 324, fbtrace_id: 'trace-1' },
          }, 400),
    );
    const ctx = context([photo('1')]);
    const warn = vi.fn();
    ctx.log.warn = warn;
    expect(await facebookAdapter.publish(ctx)).toMatchObject({
      state: 'failed', errorCode: '324', errorMessage: '(#324) Missing or invalid image file',
    });
    // The log names the refused call and Meta's trace id, and holds no token.
    expect(warn.mock.calls).toEqual([
      ['publish.facebook_refused', {
        path: '/page-1/photos', status: 400, code: '324', subcode: null, traceId: 'trace-1',
      }],
    ]);
  });
});

describe('publishing to TikTok', () => {
  const UPLOAD = 'https://open-upload.tiktokapis.com/video/?upload_id=1';
  const PHOTO_INIT = '/v2/post/publish/content/init/';
  const VIDEO_INIT = '/v2/post/publish/video/init/';

  const context = (media: PreparedMedia[], options: Record<string, unknown> = {}): PublishContext =>
    ({
      account: { id: 't', platform: 'tiktok', externalId: 'open-id', displayName: 'Club' },
      token: 'tiktok-token',
      bundle: { accessToken: 'tiktok-token' },
      postType: 'image', caption: 'On the trail', hashtags: [], media,
      options: { privacyLevel: 'SELF_ONLY', ...options },
      log: { info: () => undefined, warn: () => undefined },
    }) as unknown as PublishContext;

  const refused = (code: string, message: string, status = 400) =>
    json({ data: {}, error: { code, message, log_id: 'log-1' } }, status);
  const accepted = (data: unknown) => json({ data, error: { code: 'ok', message: '' } });

  /** TikTok: the photo endpoint insists on both fields, and on photos it can pull. */
  function tiktok(init?: () => Response) {
    return provider((call) => {
      if (call.url.href === UPLOAD) return new Response(null, { status: 201 });
      if (call.url.pathname.includes('creator_info')) {
        return accepted({
          privacy_level_options: ['FOLLOWER_OF_CREATOR', 'SELF_ONLY'],
          creator_username: 'club',
          max_video_post_duration_sec: 180,
        });
      }
      if (call.url.pathname.includes('status')) return accepted({ status: 'PUBLISH_COMPLETE' });
      if (init) return init();

      const sent = JSON.parse(call.body);
      if (call.url.pathname === PHOTO_INIT) {
        if (sent.media_type !== 'PHOTO' || !['DIRECT_POST', 'MEDIA_UPLOAD'].includes(sent.post_mode)) {
          return refused('invalid_params', 'Invalid media_type or post_mode');
        }
        return accepted({ publish_id: 'p-1' });
      }
      return accepted({ publish_id: 'v-1', upload_url: UPLOAD });
    });
  }
  const initOf = (calls: Call[]) => calls.find((call) => call.url.pathname.endsWith('/init/'));

  it.each([
    ['one photo', ['1']],
    ['a carousel, in order', ['1', '2', '3']],
  ])('posts %s directly, pulled from our URLs', async (_name, names) => {
    const calls = tiktok();
    expect(await tiktokAdapter.publish(context(names.map(photo)))).toMatchObject({
      state: 'published', containerId: 'p-1',
    });

    const init = initOf(calls)!;
    expect(`${init.method} ${init.url.pathname}`).toBe(`POST ${PHOTO_INIT}`);
    expect(init.headers.get('authorization')).toBe('Bearer tiktok-token');
    expect(JSON.parse(init.body)).toEqual({
      media_type: 'PHOTO',
      post_mode: 'DIRECT_POST',
      post_info: {
        title: 'On the trail',
        description: 'On the trail',
        privacy_level: 'SELF_ONLY',
        disable_comment: false,
        brand_content_toggle: false,
        brand_organic_toggle: false,
        auto_add_music: true,
      },
      source_info: {
        source: 'PULL_FROM_URL',
        photo_cover_index: 0,
        photo_images: names.map((name) => `https://api.kinsopa.test/v1/media/relay/${name}`),
      },
    });
    expect(calls.some((call) => call.method === 'PUT')).toBe(false);
  });

  it('posts a video directly, uploading its bytes', async () => {
    const calls = tiktok();
    expect(await tiktokAdapter.publish(context([clip(1080, 1920)]))).toMatchObject({
      state: 'published', containerId: 'v-1',
    });

    const init = initOf(calls)!;
    expect(init.url.pathname).toBe(VIDEO_INIT);
    const sent = JSON.parse(init.body);
    // The video endpoint is a direct post by itself: these two belong to photos only.
    expect(Object.keys(sent).sort()).toEqual(['post_info', 'source_info']);
    expect(sent.post_info).toMatchObject({ title: 'On the trail', privacy_level: 'SELF_ONLY' });
    expect(sent.source_info).toEqual({
      source: 'FILE_UPLOAD', video_size: 14, chunk_size: 14, total_chunk_count: 1,
    });

    const upload = calls.find((call) => call.method === 'PUT')!;
    expect(upload.body).toBe('the whole clip');
    expect(upload.headers.get('content-range')).toBe('bytes 0-13/14');
  });

  it.each([
    ['no audience was chosen', { privacyLevel: null }, 'privacy_required'],
    ['the creator is not offered that audience', { privacyLevel: 'PUBLIC_TO_EVERYONE' }, 'privacy_not_allowed'],
  ])('refuses before posting when %s', async (_name, options, errorCode) => {
    const calls = tiktok();
    expect(await tiktokAdapter.publish(context([photo('1')], options))).toMatchObject({
      state: 'failed', errorCode, retryable: false,
    });
    // The audiences come from the creator info read for this very post.
    expect(calls.map((call) => call.url.pathname)).toEqual(['/v2/post/publish/creator_info/query/']);
  });

  it('asks for the audience to be chosen again when TikTok will not take it', async () => {
    tiktok(() => refused('privacy_level_option_mismatch', 'privacy level mismatch'));
    const result = await tiktokAdapter.publish(context([photo('1')]));
    expect(result).toMatchObject({
      state: 'failed',
      errorCode: 'privacy_level_option_mismatch',
      retryable: false,
    });
    expect(result.errorMessage).toContain('audiences TikTok offers');
  });

  it.each([
    ['invalid_params', 'Invalid media_type or post_mode', 400, false],
    ['rate_limit_exceeded', 'Too many requests', 429, true],
  ])('passes on TikTok’s own %s error', async (code, message, status, retryable) => {
    const calls = tiktok(() => refused(code, message, status));
    expect(await tiktokAdapter.publish(context([photo('1')]))).toMatchObject({
      state: 'failed', errorCode: code, errorMessage: message, retryable,
    });
    expect(calls.some((call) => call.url.pathname.includes('status'))).toBe(false);
  });
});
