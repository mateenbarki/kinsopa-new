/**
 * What TikTok is actually sent, from the settings the composer saves to the request
 * that leaves this server.
 *
 * The provider is a fake that answers the way TikTok documents: Creator Info first, then
 * the post init call. Postgres, the queue, the media planner and the adapter are real.
 * This proves the shape and the values of Kinsopa's requests — not that TikTok accepts a
 * post, which only a real account can show.
 *
 * The rows live under a random workspace and are deleted again at the end.
 */
import { randomUUID } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { TIKTOK_DISCLOSURE_VERSION } from '@kinsopa/shared';
import { closeDatabase, db } from '../src/db/client.js';
import {
  mediaAssets,
  mediaObjects,
  postVariants,
  posts,
  publishJobs,
  socialAccounts,
  socialCredentials,
  users,
  workspaces,
} from '../src/db/schema.js';
import { seal } from '../src/lib/crypto.js';
import { originalObjectKey, setMediaStore } from '../src/media/storage.js';
import { mediaFixture } from './helpers/media-fixtures.js';
import { memoryMediaStore } from './helpers/memory-media-store.js';
import { enqueuePublish, runDueJobs, saveTargets, silentLogger } from '../src/publish/engine.js';

const run = randomUUID();
const state = { userId: '', workspaceId: '', tiktokAccountId: '', facebookAccountId: '' };
const store = memoryMediaStore();

const TIKTOK_API = 'https://open.tiktokapis.com/v2';
const VIDEO_INIT = `${TIKTOK_API}/post/publish/video/init/`;
const PHOTO_INIT = `${TIKTOK_API}/post/publish/content/init/`;
const UPLOAD = 'https://open-upload.tiktokapis.com/video/?upload_id=1';

/** The audiences an unapproved app is offered: TikTok documents `SELF_ONLY` only. */
const PRIVATE_ONLY = ['SELF_ONLY'];
/** What a creator whose app has been approved is offered. */
const ALL_AUDIENCES = ['PUBLIC_TO_EVERYONE', 'MUTUAL_FOLLOW_FRIENDS', 'FOLLOWER_OF_CREATOR', 'SELF_ONLY'];

interface Recorded {
  method: string;
  url: URL;
  headers: Headers;
  body: string;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** Replaces `fetch`, records every request and answers through `answer`. */
function stubProvider(answer: (call: Recorded) => Response): Recorded[] {
  const calls: Recorded[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const request = new Request(url, init);
    const body = request.method === 'GET' ? '' : await request.text();
    const call = {
      method: request.method,
      url: new URL(url),
      headers: request.headers,
      body,
    };
    calls.push(call);
    return answer(call);
  });
  return calls;
}

const accepted = (data: unknown) => json({ data, error: { code: 'ok', message: '' } });
const refused = (code: string, message = '', status = 403) =>
  json({ data: {}, error: { code, message, log_id: 'log-1' } }, status);

/**
 * A fake TikTok: Creator Info offers `privacyOptions`, the init call answers through
 * `init` when given, and the status call says the post is live.
 */
function tiktokProvider(options: {
  privacyOptions?: string[];
  init?: (call: Recorded) => Response;
} = {}): Recorded[] {
  return stubProvider((call) => {
    if (call.url.href === UPLOAD) return new Response(null, { status: 201 });
    if (call.url.pathname.includes('creator_info')) {
      return accepted({
        creator_username: 'club',
        creator_nickname: 'Club',
        privacy_level_options: options.privacyOptions ?? PRIVATE_ONLY,
        max_video_post_duration_sec: 600,
      });
    }
    if (call.url.pathname.includes('/publish/status/fetch')) {
      return accepted({ status: 'PUBLISH_COMPLETE', publicaly_available_post_id: ['7001'] });
    }
    if (call.url.pathname.endsWith('/init/')) {
      if (options.init) return options.init(call);
      return accepted(
        call.url.href === VIDEO_INIT ? { publish_id: 'v-1', upload_url: UPLOAD } : { publish_id: 'p-1' },
      );
    }
    return refused('unexpected_call', call.url.pathname, 400);
  });
}

/** The post init call, whichever endpoint it used. */
const initOf = (calls: Recorded[]) => calls.find((call) => call.url.pathname.endsWith('/init/'));
const bodyOf = (call: Recorded | undefined): Record<string, any> =>
  call ? JSON.parse(call.body) : {};

async function createAccount(
  platform: 'tiktok' | 'facebook',
  externalId: string,
  bundle: Record<string, unknown>,
): Promise<string> {
  const [account] = await db
    .insert(socialAccounts)
    .values({
      workspaceId: state.workspaceId,
      platform,
      externalId,
      displayName: `${platform} ${externalId}`,
      status: 'connected',
    })
    .returning({ id: socialAccounts.id });
  const sealed = seal(JSON.stringify(bundle));
  await db.insert(socialCredentials).values({ socialAccountId: account!.id, ...sealed });
  return account!.id;
}

/** A stored photo TikTok takes as it is: JPEG, inside its 1080×1920 picture limit. */
async function storedImage(width = 1080, height = 1350): Promise<{ assetId: string; key: string }> {
  const bytes = await readFile(mediaFixture('photo.jpg'));
  const assetId = randomUUID();
  const key = originalObjectKey(state.workspaceId, assetId);
  await db.insert(mediaAssets).values({
    id: assetId,
    workspaceId: state.workspaceId,
    userId: state.userId,
    kind: 'image',
    fileName: 'photo.jpg',
    mime: 'image/jpeg',
    sizeBytes: bytes.length,
    storageKey: key,
    width,
    height,
    // What the upload recorded: the planner reads this instead of the bytes again.
    metadata: { probe: {} },
    status: 'ready',
  });
  store.objects.set(key, bytes);
  return { assetId, key };
}

/** A stored video that meets TikTok's stream rules: H.264, 1080×1920, 30 fps. */
async function storedVideo(): Promise<{ assetId: string; key: string }> {
  const file = mediaFixture('turned.mp4');
  const bytes = await readFile(file);
  const assetId = randomUUID();
  const key = originalObjectKey(state.workspaceId, assetId);
  await db.insert(mediaAssets).values({
    id: assetId,
    workspaceId: state.workspaceId,
    userId: state.userId,
    kind: 'video',
    fileName: 'clip.mp4',
    mime: 'video/mp4',
    sizeBytes: (await stat(file)).size,
    storageKey: key,
    width: 1080,
    height: 1920,
    durationSec: 2,
    videoCodec: 'h264',
    audioCodec: 'aac',
    metadata: { probe: { fps: 30, audioChannels: 1, audioSampleRate: 44_100, indexFirst: true, fragmented: false } },
    status: 'ready',
  });
  store.objects.set(key, bytes);
  return { assetId, key };
}

async function createDraftPost(body: string): Promise<string> {
  const [post] = await db
    .insert(posts)
    .values({ workspaceId: state.workspaceId, authorUserId: state.userId, body, hashtags: [] })
    .returning({ id: posts.id });
  await db.insert(postVariants).values({
    postId: post!.id,
    socialAccountId: null,
    isOriginal: true,
    body,
    hashtags: [],
    media: [],
    options: { postType: 'image' },
  });
  return post!.id;
}

/** The TikTok settings the composer saves, with the disclosure version it writes. */
const tiktokOptions = (settings: Record<string, unknown> = {}) => ({
  tiktok: {
    privacyLevel: 'SELF_ONLY',
    disableComment: false,
    disableDuet: true,
    disableStitch: true,
    brandContentToggle: false,
    brandOrganicToggle: false,
    commercialDisclosureVersion: TIKTOK_DISCLOSURE_VERSION,
    consent: true,
    ...settings,
  },
});

/** Saves one post for one account and queues it, the way the publish route does. */
async function queuePost(input: {
  accountId: string;
  assetId: string;
  postType: 'image' | 'video';
  options: Record<string, unknown>;
  scheduledAt?: Date | null;
}): Promise<string> {
  const postId = await createDraftPost('On the trail');
  await saveTargets({
    workspaceId: state.workspaceId,
    postId,
    postType: input.postType,
    body: 'On the trail',
    hashtags: [],
    targets: [
      {
        socialAccountId: input.accountId,
        body: 'On the trail',
        hashtags: [],
        media: [{ assetId: input.assetId, fit: null }],
        options: input.options,
      },
    ],
    scheduledAt: input.scheduledAt ?? null,
    timeZone: null,
  });
  await enqueuePublish({
    workspaceId: state.workspaceId,
    postId,
    ...(input.scheduledAt === undefined ? {} : { scheduledAt: input.scheduledAt }),
  });
  return postId;
}

const targetOf = async (postId: string) =>
  (await db.select().from(postVariants).where(eq(postVariants.postId, postId))).find(
    (row) => row.socialAccountId !== null,
  )!;

const jobOf = async (postId: string) =>
  (await db.select().from(publishJobs).where(eq(publishJobs.postId, postId)))[0]!;

beforeAll(async () => {
  setMediaStore(store);
  const [user] = await db
    .insert(users)
    .values({ clerkId: `tiktok_privacy_${run}`, email: `tiktok_privacy_${run}@example.test` })
    .returning({ id: users.id });
  state.userId = user!.id;

  const [workspace] = await db
    .insert(workspaces)
    .values({ name: 'TikTok privacy test', slug: `tiktok-privacy-${run}`, ownerUserId: state.userId })
    .returning({ id: workspaces.id });
  state.workspaceId = workspace!.id;

  state.tiktokAccountId = await createAccount('tiktok', `open-id-${run}`, {
    accessToken: 'tiktok-token',
    expiresAt: null,
    tokenType: 'bearer',
    extra: { openId: `open-id-${run}` },
  });
  state.facebookAccountId = await createAccount('facebook', `page-${run}`, {
    accessToken: 'system-user-token',
    expiresAt: null,
    tokenType: 'bearer',
    extra: { pageId: `page-${run}`, loginType: 'facebook-unified' },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

afterAll(async () => {
  setMediaStore(null);
  await db.delete(mediaObjects).where(eq(mediaObjects.workspaceId, state.workspaceId));
  // Cascades to accounts, credentials, variants, jobs and attempts.
  await db.delete(workspaces).where(eq(workspaces.id, state.workspaceId));
  await db.delete(users).where(eq(users.id, state.userId));
  await closeDatabase();
});

describe('the privacy the user chose', () => {
  it('reaches TikTok as SELF_ONLY when the composer saved “Only me”', async () => {
    const photo = await storedImage();
    const postId = await queuePost({
      accountId: state.tiktokAccountId,
      assetId: photo.assetId,
      postType: 'image',
      options: tiktokOptions(),
    });
    const calls = tiktokProvider();

    await runDueJobs(5, silentLogger);

    expect((await targetOf(postId)).status).toBe('published');
    expect(bodyOf(initOf(calls)).post_info.privacy_level).toBe('SELF_ONLY');
  });

  it('survives being scheduled, and is the value the worker sends', async () => {
    const photo = await storedImage();
    const when = new Date(Date.now() + 60 * 60_000);
    const postId = await queuePost({
      accountId: state.tiktokAccountId,
      assetId: photo.assetId,
      postType: 'image',
      options: tiktokOptions(),
      scheduledAt: when,
    });

    // Stored on the destination, not only in the request.
    const stored = (await targetOf(postId)).options as { tiktok?: { privacyLevel?: string } };
    expect(stored.tiktok?.privacyLevel).toBe('SELF_ONLY');
    expect((await jobOf(postId)).nextRunAt!.getTime()).toBe(when.getTime());

    const calls = tiktokProvider();
    await runDueJobs(5, silentLogger);
    // Not due yet: nothing left the server.
    expect(calls).toHaveLength(0);

    await db
      .update(publishJobs)
      .set({ nextRunAt: new Date() })
      .where(eq(publishJobs.id, (await jobOf(postId)).id));
    await runDueJobs(5, silentLogger);

    expect((await targetOf(postId)).status).toBe('published');
    expect(bodyOf(initOf(calls)).post_info.privacy_level).toBe('SELF_ONLY');
  });

  it('is sent with a video post too, and the video path is otherwise unchanged', async () => {
    const clip = await storedVideo();
    const postId = await queuePost({
      accountId: state.tiktokAccountId,
      assetId: clip.assetId,
      postType: 'video',
      options: tiktokOptions(),
    });
    const calls = tiktokProvider();

    await runDueJobs(5, silentLogger);

    expect((await targetOf(postId)).status).toBe('published');
    const init = initOf(calls)!;
    expect(init.url.href).toBe(VIDEO_INIT);
    expect(bodyOf(init).post_info.privacy_level).toBe('SELF_ONLY');
    // The photo endpoint's two fields never reach the video endpoint.
    expect(bodyOf(init)).not.toHaveProperty('media_type');
    expect(bodyOf(init)).not.toHaveProperty('post_mode');
    expect(calls.some((call) => call.method === 'PUT' && call.url.href === UPLOAD)).toBe(true);
  });

  it('is refused before any post when Creator Info does not offer it', async () => {
    const photo = await storedImage();
    const postId = await queuePost({
      accountId: state.tiktokAccountId,
      assetId: photo.assetId,
      postType: 'image',
      options: tiktokOptions(),
    });
    const calls = tiktokProvider({ privacyOptions: ['PUBLIC_TO_EVERYONE'] });

    await runDueJobs(5, silentLogger);

    const target = await targetOf(postId);
    expect(target.status).toBe('failed');
    expect(target.errorCode).toBe('privacy_not_allowed');
    expect(initOf(calls)).toBeUndefined();
  });

  it('refuses a public post while TikTok has not approved the app', async () => {
    const photo = await storedImage();
    const postId = await queuePost({
      accountId: state.tiktokAccountId,
      assetId: photo.assetId,
      postType: 'image',
      options: tiktokOptions({ privacyLevel: 'PUBLIC_TO_EVERYONE' }),
    });
    const calls = tiktokProvider({ privacyOptions: PRIVATE_ONLY });

    await runDueJobs(5, silentLogger);

    const target = await targetOf(postId);
    expect(target.status).toBe('failed');
    expect(target.errorCode).toBe('unaudited_client_can_only_post_to_private_accounts');
    expect(target.errorMessage).toContain('Only me');
    // Nothing was sent: the post was refused before the init call.
    expect(initOf(calls)).toBeUndefined();
  });

  /**
   * The production failure: “Only me” was chosen, Kinsopa sent SELF_ONLY, and TikTok
   * refused because an unapproved app may only post from a TikTok account that is
   * itself set to private. Kinsopa used to answer that with “choose Only me”, which the
   * user had already done.
   */
  it('explains a private post TikTok refused because the TikTok account is not private', async () => {
    const photo = await storedImage();
    const postId = await queuePost({
      accountId: state.tiktokAccountId,
      assetId: photo.assetId,
      postType: 'image',
      options: tiktokOptions(),
    });
    const calls = tiktokProvider({
      privacyOptions: ALL_AUDIENCES,
      init: () =>
        refused(
          'unaudited_client_can_only_post_to_private_accounts',
          'Please review our integration guidelines',
        ),
    });

    await runDueJobs(5, silentLogger);

    // The request that TikTok refused really did carry the private level.
    expect(bodyOf(initOf(calls)).post_info.privacy_level).toBe('SELF_ONLY');

    const target = await targetOf(postId);
    expect(target.status).toBe('failed');
    expect(target.errorCode).toBe('tiktok_account_not_private');
    expect(target.errorMessage).toContain('set this account to private');
    expect(target.errorMessage).not.toContain('Choose "Only me"');
    // Never retried on its own: nothing was posted and nothing changed on its side.
    expect((await jobOf(postId)).status).toBe('failed');
  });
});

describe('the commercial-content disclosure', () => {
  const disclosureOf = async (settings: Record<string, unknown>) => {
    const photo = await storedImage();
    const postId = await queuePost({
      accountId: state.tiktokAccountId,
      assetId: photo.assetId,
      postType: 'image',
      options: tiktokOptions(settings),
    });
    const calls = tiktokProvider();
    await runDueJobs(5, silentLogger);
    return { post: bodyOf(initOf(calls)).post_info, target: await targetOf(postId) };
  };

  it('sends both toggles false when neither box was ticked', async () => {
    const { post } = await disclosureOf({});
    expect(post.brand_content_toggle).toBe(false);
    expect(post.brand_organic_toggle).toBe(false);
  });

  it('sends both toggles true when both boxes were ticked', async () => {
    const { post } = await disclosureOf({ brandContentToggle: true, brandOrganicToggle: true });
    expect(post.brand_content_toggle).toBe(true);
    expect(post.brand_organic_toggle).toBe(true);
  });

  it('sends only brand_content_toggle for “This is a paid partnership”', async () => {
    const { post } = await disclosureOf({ brandContentToggle: true, brandOrganicToggle: false });
    expect(post.brand_content_toggle).toBe(true);
    expect(post.brand_organic_toggle).toBe(false);
  });

  it('sends only brand_organic_toggle for “Your brand is being promoted”', async () => {
    const { post } = await disclosureOf({ brandContentToggle: false, brandOrganicToggle: true });
    expect(post.brand_content_toggle).toBe(false);
    expect(post.brand_organic_toggle).toBe(true);
  });

  it('refuses a disclosure saved with the old, swapped mapping instead of guessing', async () => {
    const photo = await storedImage();
    const postId = await queuePost({
      accountId: state.tiktokAccountId,
      assetId: photo.assetId,
      postType: 'image',
      // Saved before the boxes were labelled correctly: the marker is missing.
      options: tiktokOptions({ brandContentToggle: true, commercialDisclosureVersion: undefined }),
    });
    const calls = tiktokProvider();

    await runDueJobs(5, silentLogger);

    const target = await targetOf(postId);
    expect(target.status).toBe('failed');
    expect(target.errorCode).toBe('commercial_disclosure_unconfirmed');
    expect(initOf(calls)).toBeUndefined();
  });
});

describe('Facebook, which this change does not touch', () => {
  it('still publishes its photo as the Page', async () => {
    const photo = await storedImage(1200, 1500);
    const postId = await queuePost({
      accountId: state.facebookAccountId,
      assetId: photo.assetId,
      postType: 'image',
      options: {},
    });
    const calls = stubProvider((call) =>
      call.url.searchParams.get('fields') === 'access_token'
        ? json({ access_token: 'page-token', id: `page-${run}` })
        : json({ id: 'photo-1', post_id: '1001' }),
    );

    await runDueJobs(5, silentLogger);

    expect((await targetOf(postId)).status).toBe('published');
    const post = calls.find((call) => call.url.pathname.endsWith('/photos'))!;
    expect(new URLSearchParams(post.body).get('access_token')).toBe('page-token');
  });
});
