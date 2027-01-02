/**
 * The worker loop and what it does when things go wrong: a tick that fails, a provider or
 * a store that never answers, a process that died. The database is real and the adapter is
 * fake, so what counts is how often it was asked to publish.
 *
 * It works on a database of its own: a worker takes every due job it can find.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { Client } from 'pg';
import type { FastifyBaseLogger } from 'fastify';
import { and, eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdapterResult, PublishContext } from '../src/publish/adapters/types.js';

const adminUrl = process.env.DATABASE_URL!;
const database = `kinsopa_worker_${randomBytes(6).toString('hex')}`;
const scratchUrl = new URL(adminUrl);
scratchUrl.pathname = `/${database}`;
process.env.DATABASE_URL = scratchUrl.toString();
process.env.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 6).toString('base64');
process.env.WORKER_INTERVAL_MS = '500';

const publish = vi.fn<(ctx: PublishContext) => Promise<AdapterResult>>();
const checkStatus = vi.fn<(ctx: PublishContext, id: string) => Promise<AdapterResult>>();
const prepareMedia = vi.fn();
const sweepTempMedia = vi.fn();
vi.mock('../src/publish/adapters/index.js', () => ({
  adapterFor: () => ({ key: 'facebook', publish, checkStatus }),
}));
vi.mock('../src/publish/media.js', () => ({ prepareMedia }));
vi.mock('../src/publish/media-lifecycle.js', async (original) => ({
  ...(await original<object>()),
  sweepTempMedia,
}));

const { closeDatabase, db } = await import('../src/db/client.js');
const { runMigrations } = await import('../src/db/migrations.js');
const { postVariants, posts, publishJobs, socialAccounts, socialCredentials, users, workspaces } =
  await import('../src/db/schema.js');
const { seal } = await import('../src/lib/crypto.js');
const engine = await import('../src/publish/engine.js');
const { startWorker, stopWorker, workerSnapshot } = await import('../src/publish/worker.js');
const { getPost, listPosts } = await import('../src/services/posts.js');

const TOKEN = 'token-that-must-never-be-logged';
const deadlines = { ...engine.JOB_DEADLINES_MS };
let workspaceId = '';
let userId = '';
let accountId = '';
let lines: { msg: string; fields: Record<string, unknown> }[] = [];

const write = (fields: Record<string, unknown>, msg: string) => void lines.push({ msg, fields });
const log = { info: write, warn: write, error: write } as unknown as FastifyBaseLogger;
const jobLog = {
  info: (msg: string, fields = {}) => write(fields, msg),
  warn: (msg: string, fields = {}) => write(fields, msg),
  error: (msg: string, fields = {}) => write(fields, msg),
};
const never = <T>() => new Promise<T>(() => undefined);

async function admin(statement: string): Promise<void> {
  const client = new Client({ connectionString: adminUrl });
  await client.connect();
  try {
    await client.query(statement);
  } finally {
    await client.end();
  }
}

const target = (body: string) => ({
  workspaceId, postType: 'text' as const, body, hashtags: [], scheduledAt: null, timeZone: null,
  targets: [{ socialAccountId: accountId, body, hashtags: [], media: [], options: {} }],
});

async function queue(body = 'Hello', scheduledAt: Date | null = null): Promise<string> {
  const [post] = await db
    .insert(posts)
    .values({ workspaceId, authorUserId: userId, body, hashtags: [] })
    .returning({ id: posts.id });
  await engine.saveTargets({ ...target(body), postId: post!.id, scheduledAt });
  await engine.enqueuePublish({ workspaceId, postId: post!.id, scheduledAt });
  return post!.id;
}

const jobsOf = (postId: string) => db.select().from(publishJobs).where(eq(publishJobs.postId, postId));
const destination = and(eq(postVariants.isOriginal, false));
async function stateOf(postId: string) {
  const [job] = await jobsOf(postId);
  const [variant] = await db
    .select()
    .from(postVariants)
    .where(and(eq(postVariants.postId, postId), destination));
  const [post] = await db.select().from(posts).where(eq(posts.id, postId));
  return { job: job!.status, variant: variant!.status, post: post!.status };
}
const events = () => lines.map((line) => line.msg);

beforeAll(async () => {
  await admin(`create database ${database}`);
  await runMigrations();
  const [user] = await db
    .insert(users)
    .values({ clerkId: `worker_${randomUUID()}`, email: 'worker@example.test' })
    .returning({ id: users.id });
  userId = user!.id;
  const [workspace] = await db
    .insert(workspaces)
    .values({ name: 'Worker', slug: `worker-${randomUUID()}`, ownerUserId: userId })
    .returning({ id: workspaces.id });
  workspaceId = workspace!.id;
  const [account] = await db
    .insert(socialAccounts)
    .values({ workspaceId, platform: 'facebook', externalId: 'page', displayName: 'Page', status: 'connected' })
    .returning({ id: socialAccounts.id });
  accountId = account!.id;
  await db.insert(socialCredentials).values({
    socialAccountId: accountId,
    ...seal(JSON.stringify({ accessToken: TOKEN, expiresAt: null, extra: { pageId: 'page' } })),
  });
}, 60_000);

beforeEach(() => {
  lines = [];
  publish.mockReset().mockResolvedValue({ state: 'published', providerRef: 'p1' });
  checkStatus.mockReset().mockResolvedValue({ state: 'published', providerRef: 'p1' });
  prepareMedia.mockReset().mockResolvedValue({ media: [], cleanup: async () => undefined });
  sweepTempMedia.mockReset().mockResolvedValue({ deleted: 0, failed: 0, released: 0 });
});

afterEach(async () => {
  Object.assign(engine.JOB_DEADLINES_MS, deadlines);
  vi.restoreAllMocks();
  await stopWorker();
  await db.delete(posts);
});

afterAll(async () => {
  await closeDatabase();
  await admin(`drop database if exists ${database} with (force)`);
});

describe('a job that is due', () => {
  it('is queued for now when nothing is scheduled, whatever the time zone of the database session', async () => {
    const before = Date.now();
    const postId = await queue();
    const [job] = await jobsOf(postId);
    expect(job).toMatchObject({ status: 'queued', attempts: 0 });
    expect(job!.nextRunAt!.getTime()).toBeGreaterThanOrEqual(before);
    expect(job!.nextRunAt!.getTime()).toBeLessThanOrEqual(Date.now());

    // Hours ahead of UTC and hours behind: an instant stays the same instant.
    for (const [zone, body] of [['Asia/Karachi', 'ahead'], ['America/Los_Angeles', 'behind']]) {
      await admin(`alter database ${database} set timezone to '${zone}'`);
      const client = new Client({ connectionString: process.env.DATABASE_URL });
      await client.connect();
      const id = await queue(body);
      const due = await client.query(
        `select next_run_at <= now() as due, current_setting('timezone') as zone
           from publish_jobs where post_id = $1`,
        [id],
      );
      await client.end();
      expect(due.rows[0]).toEqual({ due: true, zone });
    }
    await admin(`alter database ${database} reset timezone`);
  });

  it('is published by the running worker, and every step is logged without the token', async () => {
    startWorker(log);
    const postId = await queue();
    await vi.waitFor(async () => expect((await stateOf(postId)).job).toBe('succeeded'), { timeout: 5000 });
    await stopWorker(log);

    expect(await stateOf(postId)).toEqual({ job: 'succeeded', variant: 'published', post: 'published' });
    expect(publish).toHaveBeenCalledTimes(1);
    const own = lines.filter((line) => line.fields.postId === postId);
    expect(own.map((line) => line.msg)).toEqual([
      'publish.job_claimed', 'publish.job_started', 'publish.adapter_started',
      'publish.adapter_response', 'publish.job_completed',
    ]);
    const [job] = await jobsOf(postId);
    for (const { fields } of own) {
      expect(fields).toMatchObject({
        jobId: job!.id, platform: 'facebook', attempt: 1,
        jobStatus: expect.any(String), elapsedMs: expect.any(Number), workerId: expect.any(String),
        now: expect.stringMatching(/Z$/),
      });
      expect(fields).toHaveProperty('nextRunAt');
    }
    expect(events()).toContain('publish.worker_tick');
    expect(events().at(-1)).toBe('publish.worker_stopped');
    expect(JSON.stringify(lines)).not.toContain(TOKEN);
  });

  it('leaves a scheduled post alone until its time', async () => {
    const postId = await queue('Later', new Date(Date.now() + 60 * 60_000));
    expect(await engine.runDueJobs(5)).toBe(0);
    expect((await stateOf(postId)).variant).toBe('queued');
  });
});

describe('what the app is told', () => {
  it('reads "publishing" in the post and in the list while the provider is working', async () => {
    let answer!: (result: AdapterResult) => void;
    publish.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const postId = await queue();
    const running = engine.runDueJobs(1);
    await vi.waitFor(() => expect(publish).toHaveBeenCalled());

    const one = await getPost(workspaceId, postId);
    const list = await listPosts(workspaceId, { status: 'all', limit: 30 });
    const shown = (post: typeof one) => post.variants.find((variant) => !variant.isOriginal)!.status;
    expect([one.status, shown(one)]).toEqual(['publishing', 'publishing']);
    const listed = list.posts.find((post) => post.id === postId)!;
    expect([listed.status, shown(listed)]).toEqual(['publishing', 'publishing']);
    expect(engine.activeJobCount()).toBe(1);

    // Sending it again meanwhile adds no second job.
    await expect(engine.saveTargets({ ...target('Again'), postId })).rejects.toThrow();
    await expect(engine.enqueuePublish({ workspaceId, postId })).rejects.toThrow();
    answer({ state: 'published' });
    await running;
    expect(await jobsOf(postId)).toHaveLength(1);
    expect(engine.activeJobCount()).toBe(0);
  });

  it('moves from waiting to processing to published when the provider takes its time', async () => {
    publish.mockResolvedValue({ state: 'processing', containerId: 'c1' });
    const postId = await queue();
    await engine.runDueJobs(5, jobLog);
    expect(await stateOf(postId)).toEqual({ job: 'running', variant: 'processing', post: 'processing' });
    await db.update(publishJobs).set({ nextRunAt: new Date(Date.now() - 1000) });
    await engine.pollProcessingJobs(5, jobLog);
    expect(await stateOf(postId)).toEqual({ job: 'succeeded', variant: 'published', post: 'published' });
    expect(publish).toHaveBeenCalledTimes(1);
    expect(events()).toContain('publish.job_processing');
  });

  it('fails for good or goes back into the queue, as the adapter says', async () => {
    publish.mockResolvedValueOnce({ state: 'failed', errorCode: '100', errorMessage: 'No.' });
    const refused = await queue('refused');
    await engine.runDueJobs(1, jobLog);
    expect(await stateOf(refused)).toEqual({ job: 'failed', variant: 'failed', post: 'failed' });

    publish.mockResolvedValueOnce({ state: 'failed', errorCode: '32', errorMessage: 'Busy.', retryable: true });
    const busy = await queue('busy');
    await engine.runDueJobs(1, jobLog);
    expect(await stateOf(busy)).toEqual({ job: 'queued', variant: 'queued', post: 'queued' });
    expect(lines.filter((line) => line.msg === 'publish.job_failed').map((line) => line.fields)).toMatchObject([
      { errorCode: '100', willRetry: false, reason: 'No.' },
      { errorCode: '32', willRetry: true, reason: 'Busy.' },
    ]);
    await db.update(publishJobs).set({ nextRunAt: new Date(Date.now() - 1000) }).where(eq(publishJobs.postId, busy));
    await engine.runDueJobs(1);
    expect((await stateOf(busy)).variant).toBe('published');
  });
});

describe('sending a post while the worker takes it', () => {
  it('keeps the running job and refuses the second one', async () => {
    const postId = await queue();
    // Claimed, but the post does not say "publishing" yet.
    await db.update(publishJobs).set({ status: 'running' }).where(eq(publishJobs.postId, postId));
    await expect(engine.saveTargets({ ...target('Changed'), postId })).rejects.toMatchObject({ statusCode: 409 });
    expect(await jobsOf(postId)).toHaveLength(1);
    const [post] = await db.select().from(posts).where(eq(posts.id, postId));
    expect(post!.body).toBe('Hello');
  });
});

describe('a worker in trouble', () => {
  it('keeps running after a tick failed, and says what kind of error it was', async () => {
    const postId = await queue();
    const execute = vi.spyOn(db, 'execute');
    execute.mockRejectedValueOnce(Object.assign(new Error('connect 10.1.2.3'), { code: 'ECONNREFUSED' }));
    startWorker(log);
    await vi.waitFor(async () => expect((await stateOf(postId)).job).toBe('succeeded'), { timeout: 5000 });
    expect(events()).toContain('publish.worker_error');
    await vi.waitFor(() => expect(workerSnapshot().lastSuccessfulTick).not.toBeNull());
    expect(workerSnapshot()).toMatchObject({
      enabled: true, started: true, lastError: { step: 'publish due jobs', error: 'Error ECONNREFUSED' },
    });
    expect(JSON.stringify(workerSnapshot())).not.toContain('10.1.2.3');
  });

  it('publishes while the media housekeeping hangs', async () => {
    let release!: (result: object) => void;
    sweepTempMedia.mockReturnValue(new Promise((resolve) => (release = resolve)));
    startWorker(log);
    await vi.waitFor(() => expect(sweepTempMedia).toHaveBeenCalled(), { timeout: 5000 });
    const postId = await queue();
    await vi.waitFor(async () => expect((await stateOf(postId)).job).toBe('succeeded'), { timeout: 5000 });
    release({ deleted: 0, failed: 0, released: 0 });
  });

  it('tries again later when the stored file never arrives, and goes on with the next post', async () => {
    engine.JOB_DEADLINES_MS.prepare = 50;
    prepareMedia.mockReturnValueOnce(never());
    const stuck = await queue('stuck');
    const next = await queue('next');
    await engine.runDueJobs(5);
    expect(await stateOf(stuck)).toMatchObject({ job: 'queued', variant: 'queued' });
    expect((await stateOf(next)).variant).toBe('published');
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it('asks a person when the provider call never returns, and never sends it twice', async () => {
    engine.JOB_DEADLINES_MS.publish = 50;
    publish.mockReturnValueOnce(never());
    const stuck = await queue('stuck');
    const next = await queue('next');
    await engine.runDueJobs(5, jobLog);
    expect(await stateOf(stuck)).toEqual({ job: 'needs_review', variant: 'needs_review', post: 'needs_review' });
    expect((await stateOf(next)).variant).toBe('published');
    await engine.runDueJobs(5);
    expect(publish).toHaveBeenCalledTimes(2);
  });

  it('finishes the job in hand before it stops, and takes no other', async () => {
    let answer!: (result: AdapterResult) => void;
    publish.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const first = await queue('first');
    const second = await queue('second');
    startWorker(log);
    await vi.waitFor(() => expect(publish).toHaveBeenCalled());
    // Longer than an interval: the ticks in between must not hide the one in flight.
    await new Promise((resolve) => setTimeout(resolve, 700));
    let stopped = false;
    const stopping = stopWorker().then(() => (stopped = true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(stopped).toBe(false);
    answer({ state: 'published' });
    await stopping;
    expect((await stateOf(first)).job).toBe('succeeded');
    expect((await stateOf(second)).job).toBe('queued');
  });
});

describe('a job left behind by a process that died', () => {
  const abandon = async (postId: string, variant: 'queued' | 'publishing') => {
    await db.update(postVariants).set({ status: variant }).where(and(eq(postVariants.postId, postId), destination));
    await db
      .update(publishJobs)
      .set({ status: 'running', attempts: 1, updatedAt: new Date(Date.now() - 2 * 60 * 60_000) })
      .where(eq(publishJobs.postId, postId));
  };

  it('is queued again when nothing had been sent, and published once', async () => {
    const postId = await queue();
    await abandon(postId, 'queued');
    expect(await engine.reviewStalledJobs(jobLog)).toBe(1);
    expect(events()).toContain('publish.job_requeued');
    await engine.runDueJobs(5);
    expect(await stateOf(postId)).toEqual({ job: 'succeeded', variant: 'published', post: 'published' });
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it('goes to a person when it may have been sent', async () => {
    const postId = await queue();
    await abandon(postId, 'publishing');
    await engine.reviewStalledJobs(jobLog);
    await engine.runDueJobs(5);
    expect(await stateOf(postId)).toEqual({ job: 'needs_review', variant: 'needs_review', post: 'needs_review' });
    expect(publish).not.toHaveBeenCalled();
  });

  it('is left alone while it may still be running', async () => {
    const postId = await queue();
    await abandon(postId, 'queued');
    await db.update(publishJobs).set({ updatedAt: new Date() }).where(eq(publishJobs.postId, postId));
    expect(await engine.reviewStalledJobs()).toBe(0);
    expect((await stateOf(postId)).job).toBe('running');
  });
});
