/**
 * The API never converts media and runs no other program to look at it. It reads a file's
 * headers itself and refuses what a platform would not take; making something else of a
 * file is the browser's job.
 *
 * PATH is empty here, as in an image without FFmpeg and ffprobe, and every process the API
 * starts is recorded while an incompatible file goes through an
 * upload, a publish, the queue and the periodic sweep.
 */
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { mediaFixture } from './helpers/media-fixtures.js';
import { memoryMediaStore } from './helpers/memory-media-store.js';

const { started } = vi.hoisted(() => {
  process.env.PATH = '';
  process.env.MEDIA_URL_SECRET = 'test-media-url-secret-test-media-url-secret';
  // Signed links are built on this base, so their path is the API's own. Without it the
  // base is API_PUBLIC_URL, which carries the proxy's prefix (`https://…/api`) in some
  // deployments, and the path below would no longer be one this app serves.
  process.env.MEDIA_PUBLIC_BASE = 'http://api.test';
  return { started: [] as string[] };
});
vi.mock('node:child_process', async (original) => {
  const real = await original<typeof import('node:child_process')>();
  const note = (args: unknown[]) =>
    started.push([args[0], ...(Array.isArray(args[1]) ? args[1] : [])].join(' '));
  const record = <T extends (...args: never[]) => unknown>(start: T): T => {
    const wrap = (call: (...args: never[]) => unknown) =>
      (...args: never[]) => {
        note(args);
        return call(...args);
      };
    const recorded = wrap(start);
    // `promisify(execFile)` calls a version of its own.
    const own = (start as { [promisify.custom]?: T })[promisify.custom];
    if (own) Object.defineProperty(recorded, promisify.custom, { value: wrap(own) });
    return recorded as T;
  };
  return {
    ...real,
    execFile: record(real.execFile as never),
    exec: record(real.exec as never),
    spawn: record(real.spawn as never),
    fork: record(real.fork as never),
  };
});

const { buildApp } = await import('../src/app.js');
const { closeDatabase, db } = await import('../src/db/client.js');
const { mediaAssets, postVariants, publishJobs, socialAccounts, socialCredentials, users, workspaces } =
  await import('../src/db/schema.js');
const { env } = await import('../src/env.js');
const { seedPlans } = await import('../src/db/seed.js');
const { seal } = await import('../src/lib/crypto.js');
const { originalObjectKey, setMediaStore } = await import('../src/media/storage.js');
const { adapterFor } = await import('../src/publish/adapters/index.js');
const { enqueuePublish, runDueJobs, saveTargets } = await import('../src/publish/engine.js');
const { startWorker, stopWorker } = await import('../src/publish/worker.js');
const { createPost } = await import('../src/services/posts.js');
const { upsertUserFromClerk } = await import('../src/services/users.js');
const { setComplimentaryAccess } = await import('../src/services/subscriptions.js');

/** One pixel, in a format Instagram does not take. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
const clerkId = `convert_${randomUUID()}`;
const store = memoryMediaStore();
const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined };
let app: FastifyInstance;
let userId = '';
let workspaceId = '';
let accountId = '';

const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) =>
  app.inject({ method, url, ...(payload ? { payload: payload as object } : {}) });

async function storedPng(): Promise<string> {
  const assetId = randomUUID();
  const key = originalObjectKey(workspaceId, assetId);
  await db.insert(mediaAssets).values({
    id: assetId, workspaceId, userId, kind: 'image', fileName: 'old.png', mime: 'image/png',
    sizeBytes: PNG.length, storageKey: key, width: 1, height: 1, status: 'ready',
  });
  store.objects.set(key, PNG);
  return assetId;
}
const target = (assetId: string) => ({
  socialAccountId: accountId, body: 'Hello', hashtags: [], media: [{ assetId, fit: null }], options: {},
});
/** A post as it was queued before files were prepared in the browser. */
async function queueOld(assetId: string, scheduledAt: Date | null = null): Promise<string> {
  const post = await createPost({
    workspaceId, authorUserId: userId, body: 'Hello', hashtags: [], socialAccountIds: [],
    postType: 'image', targets: [target(assetId)],
  });
  await saveTargets({
    workspaceId, postId: post.id, postType: 'image', body: 'Hello', hashtags: [],
    targets: [target(assetId)], scheduledAt,
  });
  await enqueuePublish({ workspaceId, postId: post.id, scheduledAt });
  return post.id;
}
const variantOf = async (postId: string) =>
  (await db.select().from(postVariants).where(eq(postVariants.postId, postId))).find((row) => !row.isOriginal)!;
const expectNothingStarted = () => expect(started).toEqual([]);

beforeAll(async () => {
  setMediaStore(store);
  await seedPlans();
  app = await buildApp({ logger: false, resolveUserId: async () => clerkId });
  await upsertUserFromClerk({ clerkId, email: `${clerkId}@example.test`, name: null, imageUrl: null });
  userId = (await db.select().from(users).where(eq(users.clerkId, clerkId)))[0]!.id;
  await setComplimentaryAccess(`${clerkId}@example.test`, true);
  const created = await call('POST', '/v1/workspaces', { name: 'No conversion' });
  workspaceId = created.json().workspace.id;
  const [account] = await db
    .insert(socialAccounts)
    .values({ workspaceId, platform: 'instagram', externalId: `ig-${clerkId}`, displayName: 'ig', status: 'connected' })
    .returning({ id: socialAccounts.id });
  accountId = account!.id;
  await db.insert(socialCredentials).values({
    socialAccountId: accountId,
    ...seal(JSON.stringify({ accessToken: 't', expiresAt: null, tokenType: 'bearer', extra: {} })),
  });
});

afterAll(async () => {
  await stopWorker();
  setMediaStore(null);
  vi.restoreAllMocks();
  await db.delete(workspaces).where(eq(workspaces.id, workspaceId));
  await db.delete(users).where(eq(users.clerkId, clerkId));
  await app.close();
  await closeDatabase();
});

describe('the source of the API', () => {
  it('starts no process and names no media tool', async () => {
    const root = path.resolve(import.meta.dirname, '../src');
    const files = (await readdir(root, { recursive: true })).filter((name) => name.endsWith('.ts'));
    expect(files.length).toBeGreaterThan(40);
    for (const name of files) {
      const source = await readFile(path.join(root, name), 'utf8');
      const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      expect(code, name).not.toMatch(/child_process|ffmpeg|ffprobe|heif-convert|libx264|mediabunny|sharp\b/i);
    }
  });

  it('starts and reports itself healthy without any of them', async () => {
    const response = await call('GET', '/healthz');
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ status: 'ok', runtime: { path: '' } });
    expect(response.json()).not.toHaveProperty('mediaTools');
    expectNothingStarted();
  });
});

describe('a file the platform does not take', () => {
  it('is checked when it is uploaded, and stored as it is', async () => {
    started.length = 0;
    const base = `/v1/workspaces/${workspaceId}/media`;
    const session = await call('POST', base, {
      fileName: 'a.png', mimeType: 'image/png', sizeBytes: PNG.length, kind: 'image',
    });
    const { assetId, parts } = session.json();
    const link = new URL(parts[0].url);
    const sent = await app.inject({
      method: 'PUT', url: `/v1/media/part${link.search}`, payload: PNG,
      headers: { 'content-type': 'application/octet-stream' },
    });
    expect(sent.statusCode).toBe(200);
    const done = await call('POST', `${base}/${assetId}/complete`);
    expect(done.json().asset).toMatchObject({ status: 'ready', mimeType: 'image/png' });
    expect(store.objects.get(originalObjectKey(workspaceId, assetId))!.equals(PNG)).toBe(true);
    expectNothingStarted();
  });

  it('is refused when it is published, whatever the browser says', async () => {
    started.length = 0;
    const assetId = await storedPng();
    const post = await createPost({
      workspaceId, authorUserId: userId, body: 'Hello', hashtags: [], socialAccountIds: [], postType: 'image',
    });
    const response = await call('POST', `/v1/workspaces/${workspaceId}/posts/${post.id}/publish`, {
      postType: 'image', body: 'Hello', hashtags: [], targets: [target(assetId)],
    });
    expect(response.statusCode).toBe(422);
    expect(response.body).toContain('converted first');
    expect(await db.select().from(publishJobs).where(eq(publishJobs.postId, post.id))).toHaveLength(0);
    expectNothingStarted();
  });

  it('stops a job that was queued before, without sending or converting anything', async () => {
    started.length = 0;
    const publish = vi.spyOn(adapterFor('instagram')!, 'publish');
    const postId = await queueOld(await storedPng());
    await runDueJobs(5, quiet);
    expect(publish).not.toHaveBeenCalled();
    expect(await variantOf(postId)).toMatchObject({ status: 'failed', errorCode: 'preparation_required' });
    const [job] = await db.select().from(publishJobs).where(eq(publishJobs.postId, postId));
    expect(job).toMatchObject({ status: 'failed', attempts: 1, nextRunAt: null });
    expectNothingStarted();
  });

  it('is only read again by the worker, which warns before the scheduled time', async () => {
    started.length = 0;
    const assetId = await storedPng();
    const postId = await queueOld(assetId, new Date(Date.now() + 60 * 60_000));
    await db.update(mediaAssets).set({ metadata: {} }).where(eq(mediaAssets.id, assetId));
    startWorker(quiet as unknown as FastifyBaseLogger);
    await vi.waitFor(
      async () => {
        const [row] = await db.select().from(mediaAssets).where(eq(mediaAssets.id, assetId));
        expect(row!.metadata).toHaveProperty('probe');
      },
      { timeout: 10_000 },
    );
    await stopWorker();
    expect(store.puts).toHaveLength(0);
    expectNothingStarted();
    const seen = await call('GET', `/v1/workspaces/${workspaceId}/posts/${postId}`);
    expect(seen.json().post.variants.find((v: { isOriginal: boolean }) => !v.isOriginal)).toMatchObject({
      status: 'queued', needsPreparation: true,
    });
  });
});

describe('preparing a stored file in the browser', () => {
  const jpeg = async () => {
    const assetId = await storedPng();
    await db
      .update(mediaAssets)
      .set({ mime: 'image/jpeg', width: 1000, height: 1000, metadata: { probe: {} } })
      .where(eq(mediaAssets.id, assetId));
    return assetId;
  };

  it('hands out the file and what the API read in it, to its own workspace only', async () => {
    const assetId = await storedPng();
    const source = (await call('GET', `/v1/workspaces/${workspaceId}/media/${assetId}/source`)).json();
    expect(source.facts).toMatchObject({ kind: 'image', mimeType: 'image/png', sizeBytes: PNG.length });
    const link = new URL(source.url);
    const file = await app.inject({ method: 'GET', url: `${link.pathname}${link.search}` });
    expect(file.rawPayload.equals(PNG)).toBe(true);
    const elsewhere = await call('GET', `/v1/workspaces/${randomUUID()}/media/${assetId}/source`);
    expect(elsewhere.statusCode).toBeGreaterThanOrEqual(403);
  });

  it('still prepares a file in a format that is no longer read, from what was recorded', async () => {
    const assetId = await storedPng();
    const bytes = await readFile(mediaFixture('stream.mpegts'));
    store.objects.set(originalObjectKey(workspaceId, assetId), bytes);
    await db
      .update(mediaAssets)
      .set({ kind: 'video', mime: 'video/mp2t', width: 320, height: 180, durationSec: 2, videoCodec: 'h264', sizeBytes: bytes.length })
      .where(eq(mediaAssets.id, assetId));
    const source = (await call('GET', `/v1/workspaces/${workspaceId}/media/${assetId}/source`)).json();
    expect(source.facts).toMatchObject({ kind: 'video', mimeType: 'video/mp2t', width: 320, videoCodec: 'h264' });
  });

  it('puts the prepared file in place of the old one and keeps the schedule and the original', async () => {
    const old = await storedPng();
    const when = new Date(Date.now() + 60 * 60_000);
    const postId = await queueOld(old, when);
    const variant = await variantOf(postId);
    const url = `/v1/workspaces/${workspaceId}/posts/${postId}/targets/${variant.id}/media`;

    expect((await call('PUT', url, { media: [{ assetId: old }] })).statusCode).toBe(422);
    expect((await call('PUT', url, { media: [{ assetId: randomUUID() }] })).statusCode).toBe(400);

    const prepared = await jpeg();
    const { post } = (await call('PUT', url, { media: [{ assetId: prepared }] })).json();
    const shown = post.variants.find((v: { isOriginal: boolean }) => !v.isOriginal);
    expect(shown).toMatchObject({ status: 'queued', needsPreparation: false });
    expect(shown.media[0].assetId).toBe(prepared);
    const [job] = await db.select().from(publishJobs).where(eq(publishJobs.postId, postId));
    expect(job!.nextRunAt!.getTime()).toBe(when.getTime());
    expect(store.objects.has(originalObjectKey(workspaceId, old))).toBe(true);
  });

  it('does not change a post that is being published', async () => {
    const postId = await queueOld(await storedPng(), new Date(Date.now() + 60 * 60_000));
    const variant = await variantOf(postId);
    await db.update(postVariants).set({ status: 'publishing' }).where(eq(postVariants.id, variant.id));
    const url = `/v1/workspaces/${workspaceId}/posts/${postId}/targets/${variant.id}/media`;
    expect((await call('PUT', url, { media: [{ assetId: await jpeg() }] })).statusCode).toBe(409);
  });
});

it('keeps cleanup off in these tests, as in production', () => {
  expect(env.MEDIA_CLEANUP_ENABLED).toBe(false);
});
