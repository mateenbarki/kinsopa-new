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
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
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
import { originalObjectKey, setMediaStore } from '../src/media/storage.js';
import { memoryMediaStore } from './helpers/memory-media-store.js';
import { open, seal } from '../src/lib/crypto.js';
import { adapterFor } from '../src/publish/adapters/index.js';
import {
  backoffMsFor,
  composeCaption,
  enqueuePublish,
  jobIdempotencyKey,
  pollProcessingJobs,
  retryIdempotencyKey,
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
    vi.stubGlobal('fetch', fetchMock);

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

    vi.stubGlobal(
      'fetch',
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
    vi.stubGlobal('fetch', fetchMock);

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

    vi.stubGlobal(
      'fetch',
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
 * Publishing with media, end to end: the engine prepares a render, the adapter is
 * handed a presigned store link, and the temporary object is deleted only once
 * every destination of the post has finished with it.
 */
describe('publishing media', () => {
  const store = memoryMediaStore();
  const run2 = promisify(execFile);
  let dir = '';
  let assetId = '';
  let secondPageId = '';

  beforeAll(async () => {
    setMediaStore(store);

    dir = await mkdtemp(path.join(tmpdir(), 'kinsopa-publish-media-'));
    const jpeg = path.join(dir, 'photo.jpg');
    await run2('ffmpeg', [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc=size=1200x1500:rate=1',
      '-frames:v',
      '1',
      jpeg,
    ]);

    assetId = randomUUID();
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

    secondPageId = await createAccount('facebook', `page-two-${run}`);
  });

  afterAll(async () => {
    setMediaStore(null);
    await db.delete(mediaObjects).where(eq(mediaObjects.workspaceId, state.workspaceId));
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  /** Saves an image post for the given pages and queues one job per page. */
  async function queueImagePost(accountIds: string[]): Promise<string> {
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
      scheduledAt: null,
      timeZone: null,
    });
    await enqueuePublish({ workspaceId: state.workspaceId, postId });
    return postId;
  }

  it('publishes the rendered file and deletes it once the provider has it', async () => {
    const postId = await queueImagePost([state.facebookAccountId]);

    const fetchMock = vi.fn(async () => jsonResponse({ id: 'photo-1', post_id: '1001' }));
    vi.stubGlobal('fetch', fetchMock);

    await runDueJobs(5, silentLogger);

    const variant = (await variantsOf(postId)).find(
      (candidate) => candidate.socialAccountId !== null,
    )!;
    expect(variant.status).toBe('published');

    // The Page was given the presigned store link, never a path on this host.
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(String(init.body)).toContain('r2.example');

    const objects = await db
      .select()
      .from(mediaObjects)
      .where(eq(mediaObjects.postId, postId));
    expect(objects).toHaveLength(1);
    expect(objects[0]!.state).toBe('deleted');
    expect(store.objects.has(objects[0]!.key)).toBe(false);
  });

  it('keeps the shared file until a second destination finishes, even when it fails', async () => {
    const postId = await queueImagePost([state.facebookAccountId, secondPageId]);

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL | Request) => {
        const href = String(url);
        if (href.includes(`/page-two-${run}/photos`)) {
          return jsonResponse(
            { error: { message: 'Invalid parameter', type: 'OAuthException', code: 100 } },
            400,
          );
        }
        return jsonResponse({ id: 'photo-2', post_id: '1002' });
      }),
    );

    // Hold the second destination back, so the shared object can be observed
    // between the two rather than after both have already finished.
    const jobs = await jobsOf(postId);
    const failing = jobs.find((job) => job.socialAccountId === secondPageId)!;
    await db
      .update(publishJobs)
      .set({ nextRunAt: new Date(Date.now() + 60 * 60_000) })
      .where(eq(publishJobs.id, failing.id));

    await runDueJobs(5, silentLogger);
    const afterFirst = await db
      .select()
      .from(mediaObjects)
      .where(eq(mediaObjects.postId, postId));
    expect(afterFirst).toHaveLength(1);
    expect(afterFirst[0]!.state).toBe('stored');
    expect(store.objects.has(afterFirst[0]!.key)).toBe(true);

    await db
      .update(publishJobs)
      .set({ nextRunAt: new Date() })
      .where(eq(publishJobs.id, failing.id));
    await runDueJobs(5, silentLogger);

    const afterAll = await db
      .select()
      .from(mediaObjects)
      .where(eq(mediaObjects.postId, postId));
    expect(afterAll).toHaveLength(1);
    expect(afterAll[0]!.state).toBe('deleted');
    expect(store.objects.has(afterAll[0]!.key)).toBe(false);

    const variants = await variantsOf(postId);
    const statuses = variants
      .filter((candidate) => candidate.socialAccountId !== null)
      .map((candidate) => candidate.status)
      .sort();
    expect(statuses).toEqual(['failed', 'published']);
  });
});
