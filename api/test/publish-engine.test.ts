/**
 * The publishing engine, without any network.
 *
 * What is real: the Postgres rows, the encrypted token bundle, the queue claim
 * (`FOR UPDATE SKIP LOCKED`), the retry arithmetic and the engine's bookkeeping.
 * What is faked: the provider itself — `fetch` is replaced, so the Facebook
 * adapter's own request building runs against a canned Graph response and
 * nothing leaves the process.
 *
 * Rows are created under a random workspace and deleted again at the end.
 */
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import { closeDatabase, db } from '../src/db/client.js';
import {
  mediaAssets,
  mediaObjects,
  postVariants,
  posts,
  publishAttempts,
  publishJobs,
  socialAccounts,
  socialCredentials,
  users,
  workspaces,
} from '../src/db/schema.js';
import { env } from '../src/env.js';
import { originalObjectKey, setMediaStore } from '../src/media/storage.js';
import { mediaFixture } from './helpers/media-fixtures.js';
import { memoryMediaStore } from './helpers/memory-media-store.js';
import { open, seal } from '../src/lib/crypto.js';
import { adapterFor } from '../src/publish/adapters/index.js';
import { tiktokChunkPlan } from '../src/publish/adapters/tiktok.js';
import type { PreparedMedia, PublishContext } from '../src/publish/adapters/types.js';
import {
  adapterOptions,
  backoffMsFor,
  composeCaption,
  enqueuePublish,
  jobIdempotencyKey,
  pollProcessingJobs,
  retryIdempotencyKey,
  retryTargets,
  reviewStalledJobs,
  runDueJobs,
  saveTargets,
  silentLogger,
  validateTargets,
} from '../src/publish/engine.js';
import { stopWorker } from '../src/publish/worker.js';
import { ReconnectNeededError, accessTokenFor } from '../src/services/tokens.js';

const run = randomUUID();
const state = { userId: '', workspaceId: '', facebookAccountId: '', threadsAccountId: '' };

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/** Replaces `fetch`, answering the Page token lookup that comes before every Facebook call. */
function stubFacebook(answer: (url: string, init: RequestInit) => Promise<Response>): void {
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) =>
    url.includes('fields=access_token')
      ? jsonResponse({ access_token: 'page-access-token' })
      : answer(url, init),
  );
}

/** Creates a draft post with its Original variant, the way the composer would. */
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
    options: { postType: 'text' },
  });
  return post!.id;
}

async function createAccount(
  platform: 'facebook' | 'threads',
  externalId: string,
  bundle: Record<string, unknown> = {
    accessToken: `token-${externalId}`,
    expiresAt: null,
    tokenType: 'bearer',
    extra: { pageId: externalId, loginType: 'facebook-unified' },
  },
): Promise<string> {
  const [account] = await db
    .insert(socialAccounts)
    .values({
      workspaceId: state.workspaceId,
      platform,
      externalId,
      displayName: `${platform} test page`,
      status: 'connected',
    })
    .returning({ id: socialAccounts.id });

  const sealed = seal(JSON.stringify(bundle));
  await db.insert(socialCredentials).values({ socialAccountId: account!.id, ...sealed });
  return account!.id;
}

/** Saves one text target for the post and queues it. */
async function prepareAndQueue(postId: string, accountId: string, body: string): Promise<void> {
  await saveTargets({
    workspaceId: state.workspaceId,
    postId,
    postType: 'text',
    body,
    hashtags: ['kinsopa'],
    targets: [{ socialAccountId: accountId, body, hashtags: ['kinsopa'], media: [], options: {} }],
    scheduledAt: null,
    timeZone: null,
  });
  await enqueuePublish({ workspaceId: state.workspaceId, postId });
}

async function variantsOf(postId: string) {
  return db.select().from(postVariants).where(eq(postVariants.postId, postId));
}

async function jobsOf(postId: string) {
  return db.select().from(publishJobs).where(eq(publishJobs.postId, postId));
}

beforeAll(async () => {
  const [user] = await db
    .insert(users)
    .values({ clerkId: `publish_engine_${run}`, email: `publish_engine_${run}@example.test` })
    .returning({ id: users.id });
  state.userId = user!.id;

  const [workspace] = await db
    .insert(workspaces)
    .values({ name: 'Publish engine test', slug: `publish-engine-${run}`, ownerUserId: state.userId })
    .returning({ id: workspaces.id });
  state.workspaceId = workspace!.id;

  state.facebookAccountId = await createAccount('facebook', `page-${run}`);
  state.threadsAccountId = await createAccount('threads', `threads-${run}`);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

afterAll(async () => {
  await stopWorker();
  // Cascades to accounts, credentials, variants, jobs and attempts.
  await db.delete(workspaces).where(eq(workspaces.id, state.workspaceId));
  await db.delete(users).where(inArray(users.id, [state.userId]));
  await closeDatabase();
});

describe('adapter registry', () => {
  it('has an adapter for the three live platforms only', () => {
    expect(adapterFor('facebook')).not.toBeNull();
    expect(adapterFor('instagram')).not.toBeNull();
    expect(adapterFor('tiktok')).not.toBeNull();
  });

  it('returns null for platforms that are coming soon', () => {
    for (const platform of ['threads', 'linkedin', 'youtube', 'pinterest', 'x'] as const) {
      expect(adapterFor(platform)).toBeNull();
    }
  });

  it('refuses a coming-soon platform before queueing anything', async () => {
    const postId = await createDraftPost('Threads post');
    const problems = await validateTargets({
      workspaceId: state.workspaceId,
      postType: 'text',
      targets: [
        {
          socialAccountId: state.threadsAccountId,
          body: 'Threads post',
          hashtags: [],
          media: [],
          options: {},
        },
      ],
    });

    expect(problems).toHaveLength(1);
    expect(problems[0]!.platform).toBe('threads');
    expect(problems[0]!.issues.map((issue) => issue.field)).toContain('platform');

    await db.delete(posts).where(eq(posts.id, postId));
  });
});

describe('queue arithmetic', () => {
  it('backs off 1 min, 5 min, 25 min, then the 30 minute cap', () => {
    expect(backoffMsFor(0)).toBe(60_000);
    expect(backoffMsFor(1)).toBe(300_000);
    expect(backoffMsFor(2)).toBe(1_500_000);
    expect(backoffMsFor(3)).toBe(1_800_000);
    expect(backoffMsFor(10)).toBe(1_800_000);
    expect(backoffMsFor(-3)).toBe(60_000);
  });

  it('builds an idempotency key from the variant and its edit time', () => {
    const updatedAt = new Date('2026-01-02T03:04:05.006Z');
    expect(jobIdempotencyKey('variant-1', updatedAt)).toBe(`variant-1:${updatedAt.getTime()}`);

    const retry = retryIdempotencyKey(jobIdempotencyKey('variant-1', updatedAt), 'abc');
    expect(retry).toBe(`variant-1:${updatedAt.getTime()}:retry:abc`);
    expect(retry).not.toBe(jobIdempotencyKey('variant-1', updatedAt));
  });

  it('appends hashtags on their own lines without duplicating the #', () => {
    expect(composeCaption('Hello', [])).toBe('Hello');
    expect(composeCaption('Hello', ['#a', 'b'])).toBe('Hello\n\n#a\n#b');
    expect(composeCaption('', ['a'])).toBe('#a');
  });
});

describe('running jobs', () => {
  it('publishes a queued job once, even when publish is clicked twice', async () => {
    const postId = await createDraftPost('Hello from Kinsopa');
    await prepareAndQueue(postId, state.facebookAccountId, 'Hello from Kinsopa');
    // A double click: the unique idempotency key makes the second call a no-op.
    await enqueuePublish({ workspaceId: state.workspaceId, postId });

    const queued = await jobsOf(postId);
    expect(queued).toHaveLength(1);
    expect(queued[0]!.status).toBe('queued');

    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const href = String(url);
      if (href.includes('/feed')) return jsonResponse({ id: `page-${run}_999` });
      return jsonResponse({ error: { message: 'unexpected call', code: 100 } }, 400);
    });
    stubFacebook(fetchMock);

    const processed = await runDueJobs(5, silentLogger);
    expect(processed).toBeGreaterThanOrEqual(1);

    const variants = await variantsOf(postId);
    const accountVariant = variants.find((variant) => variant.socialAccountId !== null)!;
    expect(accountVariant.status).toBe('published');
    expect(accountVariant.remoteUrl).toBe(`https://www.facebook.com/page-${run}/posts/999`);

    const [job] = await jobsOf(postId);
    expect(job!.status).toBe('succeeded');
    expect(job!.attempts).toBe(1);

    const attempts = await db
      .select()
      .from(publishAttempts)
      .where(eq(publishAttempts.jobId, job!.id));
    expect(attempts).toHaveLength(1);
    expect(attempts[0]!.outcome).toBe('succeeded');
    expect(attempts[0]!.attemptNo).toBe(1);

    const [post] = await db.select().from(posts).where(eq(posts.id, postId));
    expect(post!.status).toBe('published');
    expect(post!.publishedAt).not.toBeNull();

    // The request carried the body with its hashtag, and the token is in the form.
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = String(init.body);
    expect(body).toContain('Hello+from+Kinsopa');
    expect(body).toContain('%23kinsopa');
  });

  it('re-queues a retryable failure with a backoff instead of failing it', async () => {
    const postId = await createDraftPost('Rate limited');
    await prepareAndQueue(postId, state.facebookAccountId, 'Rate limited');

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse(
          { error: { message: 'Application request limit reached', type: 'OAuthException', code: 32 } },
          429,
        ),
      ),
    );

    await runDueJobs(5, silentLogger);

    const variants = await variantsOf(postId);
    const accountVariant = variants.find((variant) => variant.socialAccountId !== null)!;
    expect(accountVariant.status).toBe('queued');
    expect(accountVariant.errorCode).toBe('32');

    const [job] = await jobsOf(postId);
    expect(job!.status).toBe('queued');
    expect(job!.attempts).toBe(1);
    expect(job!.nextRunAt).not.toBeNull();

    // First retry waits one minute: 1 min * 5^0.
    const delay = job!.nextRunAt!.getTime() - Date.now();
    expect(delay).toBeGreaterThan(50_000);
    expect(delay).toBeLessThanOrEqual(60_000);

    const attempts = await db
      .select()
      .from(publishAttempts)
      .where(eq(publishAttempts.jobId, job!.id));
    expect(attempts).toHaveLength(1);
    expect(attempts[0]!.outcome).toBe('failed');
    expect(attempts[0]!.errorCode).toBe('32');

    const [post] = await db.select().from(posts).where(eq(posts.id, postId));
    expect(post!.status).toBe('queued');
  });

  it('fails a non-retryable rejection and leaves other posts untouched', async () => {
    const failingPost = await createDraftPost('Rejected');
    const healthyPost = await createDraftPost('Accepted');
    await prepareAndQueue(failingPost, state.facebookAccountId, 'Rejected');
    await prepareAndQueue(healthyPost, state.facebookAccountId, 'Accepted');

    stubFacebook(
      vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
        const body = String(init?.body ?? '');
        if (body.includes('Rejected')) {
          return jsonResponse(
            { error: { message: 'Invalid parameter', type: 'OAuthException', code: 100 } },
            400,
          );
        }
        return jsonResponse({ id: `page-${run}_1000` });
      }),
    );

    await runDueJobs(5, silentLogger);

    const failingVariant = (await variantsOf(failingPost)).find(
      (variant) => variant.socialAccountId !== null,
    )!;
    expect(failingVariant.status).toBe('failed');
    expect(failingVariant.errorCode).toBe('100');

    const [failingJob] = await jobsOf(failingPost);
    expect(failingJob!.status).toBe('failed');
    expect(failingJob!.nextRunAt).toBeNull();

    const healthyVariant = (await variantsOf(healthyPost)).find(
      (variant) => variant.socialAccountId !== null,
    )!;
    expect(healthyVariant.status).toBe('published');

    const [healthyRow] = await db.select().from(posts).where(eq(posts.id, healthyPost));
    expect(healthyRow!.status).toBe('published');
  });

  it('marks the account for reconnection when the provider rejects the token', async () => {
    const postId = await createDraftPost('Token is dead');
    await prepareAndQueue(postId, state.facebookAccountId, 'Token is dead');

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse(
          {
            error: {
              message: 'Error validating access token: Session has expired.',
              type: 'OAuthException',
              code: 190,
            },
          },
          400,
        ),
      ),
    );

    await runDueJobs(5, silentLogger);

    const variant = (await variantsOf(postId)).find(
      (candidate) => candidate.socialAccountId !== null,
    )!;
    expect(variant.status).toBe('failed');
    expect(variant.errorCode).toBe('190');
    expect(variant.errorMessage).toContain('Reconnect');

    const [account] = await db
      .select()
      .from(socialAccounts)
      .where(eq(socialAccounts.id, state.facebookAccountId));
    expect(account!.status).toBe('reconnect_needed');

    // Put it back so later tests in this file can publish again.
    await db
      .update(socialAccounts)
      .set({ status: 'connected' })
      .where(eq(socialAccounts.id, state.facebookAccountId));
  });

  it('cancels a queued post and puts it back to draft', async () => {
    const postId = await createDraftPost('Scheduled then cancelled');
    await prepareAndQueue(postId, state.facebookAccountId, 'Scheduled then cancelled');

    const { cancelPost } = await import('../src/publish/engine.js');
    await cancelPost({ workspaceId: state.workspaceId, postId });

    const [job] = await jobsOf(postId);
    expect(job!.status).toBe('cancelled');

    const variant = (await variantsOf(postId)).find(
      (candidate) => candidate.socialAccountId !== null,
    )!;
    expect(variant.status).toBe('draft');

    const [post] = await db.select().from(posts).where(eq(posts.id, postId));
    expect(post!.status).toBe('draft');
    expect(post!.scheduledAt).toBeNull();
  });

  it('resolves an unconfirmed publish by polling instead of posting again', async () => {
    const postId = await createDraftPost('Unconfirmed');
    await prepareAndQueue(postId, state.facebookAccountId, 'Unconfirmed');

    // Pretend a previous attempt created the video but never read the answer.
    const variant = (await variantsOf(postId)).find(
      (candidate) => candidate.socialAccountId !== null,
    )!;
    await db
      .update(postVariants)
      .set({ status: 'processing', remoteContainerId: 'video-42' })
      .where(eq(postVariants.id, variant.id));
    await db
      .update(publishJobs)
      .set({ status: 'running', nextRunAt: new Date(Date.now() - 1000) })
      .where(eq(publishJobs.postId, postId));

    const fetchMock = vi.fn(async () =>
      jsonResponse({ status: { video_status: 'ready' }, permalink_url: 'https://facebook.test/reel/42' }),
    );
    stubFacebook(fetchMock);

    const polled = await pollProcessingJobs(5, silentLogger);
    expect(polled).toBeGreaterThanOrEqual(1);

    const after = (await variantsOf(postId)).find(
      (candidate) => candidate.socialAccountId !== null,
    )!;
    expect(after.status).toBe('published');
    expect(after.remoteUrl).toBe('https://facebook.test/reel/42');

    const [job] = await jobsOf(postId);
    expect(job!.status).toBe('succeeded');

    // The only call was the status lookup: nothing was published a second time.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]![0])).toContain('video-42');
  });

  it('sends an unconfirmed publish to a person after half an hour', async () => {
    const postId = await createDraftPost('Stuck');
    await prepareAndQueue(postId, state.facebookAccountId, 'Stuck');

    const variant = (await variantsOf(postId)).find(
      (candidate) => candidate.socialAccountId !== null,
    )!;
    await db
      .update(postVariants)
      .set({
        status: 'processing',
        remoteContainerId: 'video-43',
        updatedAt: new Date(Date.now() - 2 * 60 * 60 * 1000),
      })
      .where(eq(postVariants.id, variant.id));
    await db
      .update(publishJobs)
      .set({ status: 'running', nextRunAt: new Date(Date.now() - 1000) })
      .where(eq(publishJobs.postId, postId));

    stubFacebook(
      vi.fn(async () => jsonResponse({ status: { video_status: 'processing' } })),
    );

    await pollProcessingJobs(5, silentLogger);

    const after = (await variantsOf(postId)).find(
      (candidate) => candidate.socialAccountId !== null,
    )!;
    expect(after.status).toBe('needs_review');

    const [job] = await jobsOf(postId);
    expect(job!.status).toBe('needs_review');

    const [post] = await db.select().from(posts).where(eq(posts.id, postId));
    expect(post!.status).toBe('needs_review');
  });


  it('saves the same target twice without duplicating the variant', async () => {
    const postId = await createDraftPost('First text');
    const target = {
      socialAccountId: state.facebookAccountId,
      body: 'First text',
      hashtags: ['one'],
      media: [],
      options: {},
    };

    await saveTargets({
      workspaceId: state.workspaceId,
      postId,
      postType: 'text',
      body: 'First text',
      hashtags: ['one'],
      targets: [target],
      scheduledAt: null,
    });
    await saveTargets({
      workspaceId: state.workspaceId,
      postId,
      postType: 'text',
      body: 'Second text',
      hashtags: ['two'],
      targets: [{ ...target, body: 'Second text', hashtags: ['two'] }],
      scheduledAt: new Date(Date.now() + 60 * 60 * 1000),
      timeZone: 'Europe/Berlin',
    });

    const variants = await variantsOf(postId);
    expect(variants.filter((variant) => variant.socialAccountId !== null)).toHaveLength(1);
    const accountVariant = variants.find((variant) => variant.socialAccountId !== null)!;
    expect(accountVariant.body).toBe('Second text');
    expect(accountVariant.hashtags).toEqual(['two']);
    expect(accountVariant.options).toMatchObject({ postType: 'text' });

    const original = variants.find((variant) => variant.isOriginal)!;
    expect(original.body).toBe('Second text');
    expect(original.options).toMatchObject({ postType: 'text' });

    const [post] = await db.select().from(posts).where(eq(posts.id, postId));
    expect(post!.scheduledAt).not.toBeNull();
    expect(post!.timeZone).toBe('Europe/Berlin');
  });

  it('does nothing when no job is due', async () => {
    expect(await pollProcessingJobs(5, silentLogger)).toBe(0);
  });
});

describe('token access', () => {
  it('refreshes an expiring token under the account lock and stores the new one', async () => {
    process.env.FACEBOOK_APP_ID = 'test-facebook-app-id';
    process.env.FACEBOOK_APP_SECRET = 'test-facebook-app-secret';

    const accountId = await createAccount('facebook', `refresh-${run}`, {
      accessToken: 'old-token',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      tokenType: 'bearer',
      extra: {
        pageId: `refresh-${run}`,
        loginType: 'facebook-unified',
        clientBusinessId: 'business-1',
      },
    });

    const fetchMock = vi.fn(async () =>
      jsonResponse({ access_token: 'fresh-token', token_type: 'bearer', expires_in: 3600 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const access = await accessTokenFor(accountId);
    expect(access.token).toBe('fresh-token');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [credential] = await db
      .select()
      .from(socialCredentials)
      .where(eq(socialCredentials.socialAccountId, accountId));
    const stored = JSON.parse(open(credential!)) as { accessToken: string; expiresAt: string };
    expect(stored.accessToken).toBe('fresh-token');
    expect(Date.parse(stored.expiresAt)).toBeGreaterThan(Date.now());
  });

  it('marks the account for reconnection when the refresh is refused', async () => {
    process.env.FACEBOOK_APP_ID = 'test-facebook-app-id';
    process.env.FACEBOOK_APP_SECRET = 'test-facebook-app-secret';

    const accountId = await createAccount('facebook', `expired-${run}`, {
      accessToken: 'dead-token',
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
      extra: {
        pageId: `expired-${run}`,
        loginType: 'facebook-unified',
        clientBusinessId: 'business-1',
      },
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ error: { message: 'Invalid OAuth access token.', code: 190 } }, 400)),
    );

    await expect(accessTokenFor(accountId)).rejects.toBeInstanceOf(ReconnectNeededError);

    const [account] = await db
      .select()
      .from(socialAccounts)
      .where(eq(socialAccounts.id, accountId));
    expect(account!.status).toBe('reconnect_needed');
  });

  it('returns a non-expiring token without calling the provider', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const access = await accessTokenFor(state.facebookAccountId);
    expect(access.token).toBe(`token-page-${run}`);
    expect(access.bundle.extra?.pageId).toBe(`page-${run}`);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

/**
 * Publishing with media, end to end: the adapter is handed a presigned link to the
 * upload itself, and the file is deleted only once nothing needs it any more.
 */
describe('publishing media', () => {
  const store = memoryMediaStore();
  const jpeg = mediaFixture('photo.jpg');
  let secondPageId = '';

  beforeAll(async () => {
    setMediaStore(store);
    env.MEDIA_CLEANUP_ENABLED = true;

    secondPageId = await createAccount('facebook', `page-two-${run}`);
  });

  afterAll(async () => {
    setMediaStore(null);
    env.MEDIA_CLEANUP_ENABLED = false;
    await db.delete(mediaObjects).where(eq(mediaObjects.workspaceId, state.workspaceId));
  });

  async function uploadedPhoto(): Promise<{ assetId: string; key: string }> {
    const assetId = randomUUID();
    const key = originalObjectKey(state.workspaceId, assetId);
    await db.insert(mediaAssets).values({
      id: assetId,
      workspaceId: state.workspaceId,
      userId: state.userId,
      kind: 'image',
      fileName: 'photo.jpg',
      mime: 'image/jpeg',
      sizeBytes: (await stat(jpeg)).size,
      storageKey: key,
      width: 1200,
      height: 1500,
      status: 'ready',
    });
    store.objects.set(key, await readFile(jpeg));
    return { assetId, key };
  }

  const isStored = async ({ assetId, key }: { assetId: string; key: string }) => {
    const rows = await db.select().from(mediaAssets).where(eq(mediaAssets.id, assetId));
    expect(rows.length === 1).toBe(store.objects.has(key));
    return rows.length === 1;
  };

  /** Saves an image post for the given pages and queues one job per page. */
  async function queueImagePost(
    accountIds: string[],
    assetId: string,
    scheduledAt: Date | null = null,
  ): Promise<string> {
    const postId = await createDraftPost('Photo post');
    await saveTargets({
      workspaceId: state.workspaceId,
      postId,
      postType: 'image',
      body: 'Photo post',
      hashtags: [],
      targets: accountIds.map((socialAccountId) => ({
        socialAccountId,
        body: 'Photo post',
        hashtags: [],
        media: [{ assetId, fit: null }],
        options: {},
      })),
      scheduledAt,
      timeZone: null,
    });
    await enqueuePublish({ workspaceId: state.workspaceId, postId, scheduledAt });
    return postId;
  }

  const photoAccepted = () =>
    vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      jsonResponse({ id: 'photo-1', post_id: '1001' }),
    );
  const targetsOf = async (postId: string) =>
    (await variantsOf(postId)).filter((variant) => variant.socialAccountId !== null);
  const holdBack = async (postId: string, accountId: string) => {
    const job = (await jobsOf(postId)).find((row) => row.socialAccountId === accountId)!;
    await db
      .update(publishJobs)
      .set({ nextRunAt: new Date(Date.now() + 60 * 60_000) })
      .where(eq(publishJobs.id, job.id));
    return () =>
      db.update(publishJobs).set({ nextRunAt: new Date() }).where(eq(publishJobs.id, job.id));
  };

  it('publishes the upload itself and deletes it once the provider has it', async () => {
    const photo = await uploadedPhoto();
    const postId = await queueImagePost([state.facebookAccountId], photo.assetId);
    const fetchMock = photoAccepted();
    stubFacebook(fetchMock);
    const conversions = store.puts.length;

    await runDueJobs(5, silentLogger);

    expect((await targetsOf(postId))[0]!.status).toBe('published');
    // The Page was given the presigned link of the original, never a path on this host.
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(decodeURIComponent(String(init.body))).toContain(`r2.example/${photo.key}`);
    expect(store.puts).toHaveLength(conversions);

    expect(await isStored(photo)).toBe(false);
    const [deletion] = await db
      .select()
      .from(mediaObjects)
      .where(eq(mediaObjects.key, photo.key));
    expect(deletion!.state).toBe('deleted');
  });

  it('keeps the file until the last destination is out', async () => {
    const photo = await uploadedPhoto();
    const postId = await queueImagePost([state.facebookAccountId, secondPageId], photo.assetId);
    const resume = await holdBack(postId, secondPageId);
    stubFacebook(photoAccepted());

    await runDueJobs(5, silentLogger);
    expect((await targetsOf(postId)).map((target) => target.status).sort()).toEqual([
      'published',
      'queued',
    ]);
    expect(await isStored(photo)).toBe(true);

    await resume();
    await runDueJobs(5, silentLogger);
    expect(await isStored(photo)).toBe(false);
  });

  it('keeps the file of a failed destination so it can be retried', async () => {
    const photo = await uploadedPhoto();
    const postId = await queueImagePost([state.facebookAccountId, secondPageId], photo.assetId);
    let refuse = true;
    stubFacebook(
      vi.fn(async (url: string | URL | Request) =>
        refuse && String(url).includes(`/page-two-${run}/photos`)
          ? jsonResponse({ error: { message: 'Invalid parameter', code: 100 } }, 400)
          : jsonResponse({ id: 'photo-2', post_id: '1002' }),
      ),
    );

    await runDueJobs(5, silentLogger);
    expect((await targetsOf(postId)).map((target) => target.status).sort()).toEqual([
      'failed',
      'published',
    ]);
    expect(await isStored(photo)).toBe(true);

    refuse = false;
    await retryTargets({ workspaceId: state.workspaceId, postId });
    await runDueJobs(5, silentLogger);
    expect((await targetsOf(postId)).map((target) => target.status)).toEqual([
      'published',
      'published',
    ]);
    expect(await isStored(photo)).toBe(false);
  });

  it('keeps a file another post still has to publish', async () => {
    const photo = await uploadedPhoto();
    const later = new Date(Date.now() + 40 * 24 * 60 * 60_000);
    await queueImagePost([state.facebookAccountId], photo.assetId);
    const scheduled = await queueImagePost([state.facebookAccountId], photo.assetId, later);
    stubFacebook(photoAccepted());

    await runDueJobs(5, silentLogger);
    expect((await targetsOf(scheduled))[0]!.status).toBe('queued');
    expect(await isStored(photo)).toBe(true);
  });

  it('gives each destination the file that was prepared for it', async () => {
    const [forFirst, forSecond] = [await uploadedPhoto(), await uploadedPhoto()];
    const postId = await createDraftPost('Two versions');
    const target = (socialAccountId: string, assetId: string) => ({
      socialAccountId,
      body: 'Two versions',
      hashtags: [],
      media: [{ assetId, fit: null }],
      options: {},
    });
    await saveTargets({
      workspaceId: state.workspaceId,
      postId,
      postType: 'image',
      body: 'Two versions',
      hashtags: [],
      targets: [
        target(state.facebookAccountId, forFirst.assetId),
        target(secondPageId, forSecond.assetId),
      ],
      scheduledAt: null,
    });
    await enqueuePublish({ workspaceId: state.workspaceId, postId });
    const fetchMock = photoAccepted();
    stubFacebook(fetchMock);
    await runDueJobs(5, silentLogger);

    const sent = fetchMock.mock.calls.map(([url, init]) => [
      String(url),
      decodeURIComponent(String(init?.body)),
    ]);
    expect(sent.find(([url]) => url!.includes(`/page-${run}/`))![1]).toContain(forFirst.key);
    expect(sent.find(([url]) => url!.includes(`/page-two-${run}/`))![1]).toContain(forSecond.key);
  });

  it('tries again when storage fails before anything was sent', async () => {
    const photo = await uploadedPhoto();
    const postId = await queueImagePost([state.facebookAccountId], photo.assetId);
    const presign = store.presignGet;
    store.presignGet = async () => {
      throw new Error('socket hang up');
    };
    const fetchMock = photoAccepted();
    vi.stubGlobal('fetch', fetchMock);
    await runDueJobs(5, silentLogger);
    store.presignGet = presign;

    expect(fetchMock).not.toHaveBeenCalled();
    const [job] = await jobsOf(postId);
    expect(job).toMatchObject({ status: 'queued', attempts: 1 });
    expect(await isStored(photo)).toBe(true);
  });
});

describe('interrupted work', () => {
  it('gives a job whose process died to a person, without publishing again', async () => {
    const postId = await createDraftPost('Crashed');
    await prepareAndQueue(postId, state.facebookAccountId, 'Crashed');
    await db
      .update(publishJobs)
      .set({ status: 'running', updatedAt: new Date(Date.now() - 2 * 60 * 60_000) })
      .where(eq(publishJobs.postId, postId));
    await db
      .update(postVariants)
      .set({ status: 'publishing' })
      .where(and(eq(postVariants.postId, postId), eq(postVariants.isOriginal, false)));
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    expect(await reviewStalledJobs()).toBe(1);

    expect((await jobsOf(postId))[0]!.status).toBe('needs_review');
    const [post] = await db.select().from(posts).where(eq(posts.id, postId));
    expect(post!.status).toBe('needs_review');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not let polling postpone the review deadline', async () => {
    const postId = await createDraftPost('Waiting');
    await prepareAndQueue(postId, state.facebookAccountId, 'Waiting');
    const since = new Date(Date.now() - 10 * 60_000);
    await db
      .update(postVariants)
      .set({ status: 'processing', remoteContainerId: 'video-44', updatedAt: since })
      .where(and(eq(postVariants.postId, postId), eq(postVariants.isOriginal, false)));
    await db
      .update(publishJobs)
      .set({ status: 'running', nextRunAt: new Date(Date.now() - 1000) })
      .where(eq(publishJobs.postId, postId));
    stubFacebook(
      vi.fn(async () => jsonResponse({ status: { video_status: 'processing' } })),
    );

    await pollProcessingJobs(5, silentLogger);
    const variant = (await variantsOf(postId)).find((row) => row.socialAccountId !== null)!;
    expect(variant.status).toBe('processing');
    expect(variant.updatedAt.getTime()).toBe(since.getTime());
  });
});

describe('what the adapters receive', () => {
  it('finds the TikTok settings where the composer puts them', () => {
    expect(
      adapterOptions({
        options: {
          postType: 'video',
          tiktok: { privacyLevel: 'SELF_ONLY', disableDuet: true, brandContentToggle: true },
        },
      }),
    ).toMatchObject({
      postType: 'video',
      privacyLevel: 'SELF_ONLY',
      disableDuet: true,
      brandContent: true,
    });
  });

  it('adds the remainder of a large TikTok upload to its last chunk', () => {
    const MB = 1024 * 1024;
    expect(tiktokChunkPlan(40 * MB)).toEqual({ chunkSize: 40 * MB, totalChunks: 1 });
    // 103 MB in 10 MB chunks: ten of them, and the last one carries 13 MB.
    expect(tiktokChunkPlan(103 * MB)).toEqual({ chunkSize: 10 * MB, totalChunks: 10 });
  });
});

describe('asking Facebook about a video', () => {
  it('sends a request that fetch accepts', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        // The real constructor refuses what the network would never see.
        const request = new Request(url, init);
        expect(new URL(request.url).searchParams.get('access_token')).toBe('token');
        return jsonResponse({ status: { video_status: 'ready' }, permalink_url: 'https://fb.test/1' });
      }),
    );
    const context = {
      account: { id: 'a', platform: 'facebook', externalId: 'page-1', displayName: 'Page' },
      token: 'token',
      bundle: { accessToken: 'token', expiresAt: null },
      log: { info: () => undefined, warn: () => undefined },
    } as unknown as PublishContext;
    expect(await adapterFor('facebook')!.checkStatus!(context, 'video-1')).toMatchObject({
      state: 'published',
      remoteUrl: 'https://fb.test/1',
    });
  });
});

describe('a Facebook Reel', () => {
  const GRAPH = 'https://graph.facebook.com/v23.0';
  const UPLOAD = 'https://rupload.facebook.com/video-upload/v23.0/video-9';
  let dir = '';
  let file = '';
  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'kinsopa-reel-'));
    file = path.join(dir, 'reel.mp4');
    await writeFile(file, 'the whole reel');
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  const live = {
    status: {
      video_status: 'ready',
      uploading_phase: { status: 'complete' },
      processing_phase: { status: 'complete' },
      publishing_phase: { status: 'complete', publish_status: 'published' },
    },
    permalink_url: 'https://facebook.test/reel/9',
  };
  const context = (postType: 'video' | 'story' = 'video'): PublishContext => {
    const media: PreparedMedia = {
      kind: 'video', url: 'https://r2.example/reel', localFile: async () => file, mime: 'video/mp4',
      width: 1080, height: 1920, durationSec: 20, sizeBytes: 14,
    };
    return {
      account: { id: 'a', platform: 'facebook', externalId: 'page-1', displayName: 'Page' },
      token: 'page-token',
      bundle: { accessToken: 'page-token', expiresAt: null },
      postType, caption: 'A reel', hashtags: [], media: [media], options: {},
      log: { info: () => undefined, warn: () => undefined },
    } as unknown as PublishContext;
  };
  /** Answers each phase, and records what really went over the wire for it. */
  function facebook(answers: { upload?: () => Response; status?: unknown } = {}) {
    const calls: { method: string; url: string; headers: Headers; body: string }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      const request = new Request(url, init);
      const body = request.method === 'GET' ? '' : await request.text();
      calls.push({ method: request.method, url: url.split('?')[0]!, headers: request.headers, body });
      if (url.startsWith(UPLOAD)) return answers.upload?.() ?? jsonResponse({ success: true });
      if (request.method === 'GET') return jsonResponse(answers.status ?? live);
      if (body.includes('upload_phase=start')) return jsonResponse({ video_id: 'video-9', upload_url: UPLOAD });
      return jsonResponse({ success: true });
    }));
    return calls;
  }
  const publish = (postType?: 'video' | 'story') => adapterFor('facebook')!.publish(context(postType));
  const check = () => adapterFor('facebook')!.checkStatus!(context(), 'video-9');

  it.each([['video', 'video_reels'], ['story', 'video_stories']] as const)(
    'uses the documented method for every phase of a %s',
    async (postType, edge) => {
      const calls = facebook();
      expect(await publish(postType)).toMatchObject({ state: 'published', containerId: 'video-9' });
      expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
        `POST ${GRAPH}/page-1/${edge}`,
        `POST ${UPLOAD}`,
        `POST ${GRAPH}/page-1/${edge}`,
        `GET ${GRAPH}/video-9`,
      ]);
      const [, upload, finish] = calls;
      expect(upload!.body).toBe('the whole reel');
      expect(Object.fromEntries(upload!.headers)).toMatchObject({
        authorization: 'OAuth page-token',
        offset: '0',
        file_size: '14',
        'content-type': 'application/octet-stream',
      });
      const form = new URLSearchParams(finish!.body);
      expect(form.get('upload_phase')).toBe('finish');
      expect(form.get('video_id')).toBe('video-9');
      expect(form.get('video_state')).toBe('PUBLISHED');
    },
  );

  it('is not published when the upload is refused', async () => {
    const calls = facebook({
      upload: () => jsonResponse({ debug_info: { type: 'OffsetInvalidError' } }, 400),
    });
    expect(await publish()).toMatchObject({ state: 'failed' });
    expect(calls).toHaveLength(2);
  });

  it('is only live once Facebook says it is published, not when it has a link', async () => {
    facebook({
      status: {
        ...live,
        status: { ...live.status, publishing_phase: { status: 'in_progress', publish_status: 'not_published' } },
      },
    });
    expect((await check()).state).toBe('processing');
    facebook();
    expect(await check()).toMatchObject({ state: 'published', remoteUrl: 'https://facebook.test/reel/9' });
  });

  it('fails with the reason of the phase that failed, while the video still reads as processing', async () => {
    facebook({
      status: {
        status: {
          video_status: 'processing',
          uploading_phase: { status: 'complete' },
          processing_phase: { status: 'not_started', error: { message: 'Resolution too low.' } },
          publishing_phase: { status: 'not_started' },
        },
      },
    });
    const result = await check();
    expect(result.state).toBe('failed');
    expect(result.errorMessage).toContain('Resolution too low.');
  });
});

describe('an Instagram container that takes longer than one attempt', () => {
  const context = (lastErrorCode: string | null) =>
    ({
      account: { id: 'a', platform: 'instagram', externalId: 'ig-1', displayName: 'ig' },
      token: 'token',
      bundle: { accessToken: 'token', expiresAt: null },
      postType: 'video',
      caption: '',
      hashtags: [],
      media: [],
      options: {},
      lastErrorCode,
      log: { info: () => undefined, warn: () => undefined },
    }) as unknown as PublishContext;

  const provider = (statusCode: string) => {
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL | Request) => {
        calls.push(new URL(String(url)).pathname);
        if (String(url).includes('media_publish')) return jsonResponse({ id: 'media-1' });
        if (String(url).includes('permalink')) return jsonResponse({ permalink: 'https://ig.test/p/1' });
        return jsonResponse({ status_code: statusCode });
      }),
    );
    return calls;
  };
  const check = (code: string | null) => adapterFor('instagram')!.checkStatus!(context(code), 'box-1');

  it('is published once it is ready, when no publish call was ever made', async () => {
    const calls = provider('FINISHED');
    expect(await check('awaiting_container')).toMatchObject({
      state: 'published',
      remoteUrl: 'https://ig.test/p/1',
    });
    expect(calls.filter((call) => call.endsWith('/media_publish'))).toHaveLength(1);
  });

  it('is never published twice when an earlier call may have worked', async () => {
    const calls = provider('FINISHED');
    expect((await check('outcome_unknown')).state).toBe('processing');
    expect(calls.some((call) => call.endsWith('/media_publish'))).toBe(false);
  });

  it('is recognised as live when Instagram says so', async () => {
    provider('PUBLISHED');
    expect((await check('outcome_unknown')).state).toBe('published');
  });
});
