/**
 * How long an uploaded file stays, and how an interrupted upload continues.
 *
 * Postgres, the file check and the services are real; only the bucket is in memory, so each
 * test can see exactly what is stored and can make the bucket fail.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { memoryMediaStore, type MemoryMediaStore } from './helpers/memory-media-store.js';

vi.hoisted(() => {
  process.env.MEDIA_URL_SECRET = 'test-media-url-secret-test-media-url-secret';
});

const { closeDatabase, db } = await import('../src/db/client.js');
const { mediaAssets, mediaObjects, postVariants, posts, publishJobs, socialAccounts, users, workspaces } =
  await import('../src/db/schema.js');
const { env } = await import('../src/env.js');
const { encodePartToken } = await import('../src/media/sign.js');
const { originalObjectKey, setMediaStore } = await import('../src/media/storage.js');
const { sweepTempMedia } = await import('../src/publish/media-lifecycle.js');
const { cleanupAssets, cleanupReport } = await import('../src/publish/media-cleanup.js');
const { releaseVariantAssets } = await import('../src/publish/asset-retention.js');
const { enqueuePublish, saveTargets, validateTargets } = await import('../src/publish/engine.js');
const { deleteWorkspace } = await import('../src/services/workspaces.js');
const { createPost, deletePost, duplicatePost, listPosts, updatePost } = await import(
  '../src/services/posts.js'
);
const {
  appendPart,
  completeUpload,
  createUploadSession,
  deleteAsset,
  getAssetRow,
  resumeUploadSession,
} = await import('../src/services/media.js');

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const id = randomUUID();

let userId = '';
let workspaceId = '';
let accountId = '';
let store: MemoryMediaStore;

const ago = (milliseconds: number) => new Date(Date.now() - milliseconds);

async function startUpload(bytes = PNG, kind: 'image' | 'video' = 'image') {
  return createUploadSession({
    workspaceId,
    userId,
    fileName: 'photo.png',
    mimeType: kind === 'image' ? 'image/png' : 'video/mp4',
    sizeBytes: bytes.length,
    kind,
  });
}

/** PUTs one part the way the browser does: with the signed link it was given. */
async function sendPart(url: string, body: Buffer): Promise<void> {
  const query = new URL(url).searchParams;
  await appendPart({
    token: encodePartToken({
      assetId: query.get('assetId')!,
      part: Number(query.get('part')),
      exp: Number(query.get('exp')),
      sig: query.get('sig')!,
    }),
    body,
  });
}

async function uploaded(): Promise<{ assetId: string; key: string }> {
  const session = await startUpload();
  await sendPart(session.parts[0]!.url, PNG);
  await completeUpload({ workspaceId, assetId: session.assetId });
  return { assetId: session.assetId, key: originalObjectKey(workspaceId, session.assetId) };
}

const exists = async (assetId: string) =>
  (await db.select().from(mediaAssets).where(eq(mediaAssets.id, assetId))).length === 1;

const target = (assetIds: string[]) => ({
  socialAccountId: accountId,
  body: 'Hello',
  hashtags: [],
  media: assetIds.map((assetId) => ({ assetId, fit: null })),
  options: {},
});

const draftWith = (...assetIds: string[]) =>
  createPost({
    workspaceId,
    authorUserId: userId,
    body: 'Hello',
    hashtags: [],
    socialAccountIds: [],
    postType: 'image',
    targets: [target(assetIds)],
  });

async function schedule(assetId: string, when: Date): Promise<string> {
  const post = await draftWith(assetId);
  await saveTargets({
    workspaceId,
    postId: post.id,
    postType: 'image',
    body: 'Hello',
    hashtags: [],
    targets: [target([assetId])],
    scheduledAt: when,
  });
  await enqueuePublish({ workspaceId, postId: post.id, scheduledAt: when });
  return post.id;
}

/** Puts a post where a finished job would have left it. */
async function finish(postId: string, status: 'published' | 'failed', at = new Date()) {
  await db
    .update(publishJobs)
    .set({ status: status === 'published' ? 'succeeded' : 'failed' })
    .where(eq(publishJobs.postId, postId));
  await db
    .update(postVariants)
    .set({ status, updatedAt: at })
    .where(eq(postVariants.postId, postId));
  await db.update(posts).set({ status }).where(eq(posts.id, postId));
}

beforeAll(async () => {
  const [user] = await db
    .insert(users)
    .values({ clerkId: `retention_${id}`, email: `retention_${id}@example.test` })
    .returning({ id: users.id });
  userId = user!.id;
  const [workspace] = await db
    .insert(workspaces)
    .values({ name: 'Retention test', slug: `retention-${id}`, ownerUserId: userId })
    .returning({ id: workspaces.id });
  workspaceId = workspace!.id;
  const [account] = await db
    .insert(socialAccounts)
    .values({ workspaceId, platform: 'facebook', externalId: `page-${id}`, displayName: 'Page' })
    .returning({ id: socialAccounts.id });
  accountId = account!.id;
});

beforeEach(() => {
  store = memoryMediaStore();
  setMediaStore(store);
  env.MEDIA_CLEANUP_ENABLED = true;
});

afterAll(async () => {
  setMediaStore(null);
  await db.delete(mediaObjects).where(eq(mediaObjects.workspaceId, workspaceId));
  await db.delete(workspaces).where(eq(workspaces.id, workspaceId));
  await db.delete(users).where(eq(users.id, userId));
  await closeDatabase();
});

describe('what keeps an uploaded file', () => {
  it('survives every sweep while a scheduled post waits for it', async () => {
    const photo = await uploaded();
    await schedule(photo.assetId, new Date(Date.now() + 90 * DAY));
    await db
      .update(mediaAssets)
      .set({ createdAt: ago(400 * DAY) })
      .where(eq(mediaAssets.id, photo.assetId));

    await cleanupAssets();
    await sweepTempMedia();
    expect(await exists(photo.assetId)).toBe(true);
    expect(store.objects.has(photo.key)).toBe(true);
  });

  it('cannot be deleted by hand from a draft or a scheduled post', async () => {
    const [drafted, scheduled, free] = [await uploaded(), await uploaded(), await uploaded()];
    await draftWith(drafted.assetId);
    await schedule(scheduled.assetId, new Date(Date.now() + DAY));

    for (const photo of [drafted, scheduled]) {
      await expect(deleteAsset(workspaceId, photo.assetId)).rejects.toMatchObject({ statusCode: 409 });
      expect(store.objects.has(photo.key)).toBe(true);
    }
    await deleteAsset(workspaceId, free.assetId);
    expect(await exists(free.assetId)).toBe(false);
    expect(store.objects.has(free.key)).toBe(false);
  });

  it('is removed by the sweep once every post is done with it, whatever its age', async () => {
    const photo = await uploaded();
    await finish(await schedule(photo.assetId, new Date()), 'published');
    await cleanupAssets();
    expect(await exists(photo.assetId)).toBe(false);
    expect(store.objects.has(photo.key)).toBe(false);
  });

  it('outlives a failure for as long as the post can be retried', async () => {
    const photo = await uploaded();
    const postId = await schedule(photo.assetId, new Date());
    await finish(postId, 'failed');
    await cleanupAssets();
    expect(await exists(photo.assetId)).toBe(true);

    await finish(postId, 'failed', ago((env.MEDIA_FAILED_RETENTION_HOURS + 1) * HOUR));
    await cleanupAssets();
    expect(await exists(photo.assetId)).toBe(false);
  });

  it('goes with its post, unless another post uses it', async () => {
    const [own, shared] = [await uploaded(), await uploaded()];
    const first = await draftWith(own.assetId, shared.assetId);
    await draftWith(shared.assetId);
    await deletePost(workspaceId, first.id);
    expect(await exists(own.assetId)).toBe(false);
    expect(await exists(shared.assetId)).toBe(true);
  });
});

describe('automatic cleanup', () => {
  /**
   * A report names the files it would remove, oldest first. One report answers for every
   * file: asking again per file would re-run the same query — and its planning — five times.
   */
  const inReport = (report: { sample: { assetId: string; reason: string }[] }, assetId: string) =>
    report.sample.find((file) => file.assetId === assetId)?.reason;

  it('is off unless it is switched on', async () => {
    const { execFileSync } = await import('node:child_process');
    const childEnv = { ...process.env };
    delete childEnv.MEDIA_CLEANUP_ENABLED;
    const script = "import('./src/env.ts').then(({ env }) => console.log(env.MEDIA_CLEANUP_ENABLED))";
    const out = execFileSync('node_modules/.bin/tsx', ['-e', script], { env: childEnv }).toString();
    expect(out.trim()).toBe('false');
  });

  it('removes nothing while it is off, and reports exactly what it then removes', async () => {
    env.MEDIA_CLEANUP_ENABLED = false;
    const [done, unused, abandoned, waiting, fresh] = [
      await uploaded(), await uploaded(), (await startUpload()).assetId, await uploaded(), await uploaded(),
    ];
    const postId = await schedule(done.assetId, new Date());
    await finish(postId, 'published');
    await schedule(waiting.assetId, new Date(Date.now() + 90 * DAY));
    const old = ago((env.MEDIA_RETENTION_HOURS + 1) * HOUR);
    for (const assetId of [unused.assetId, abandoned, waiting.assetId]) {
      await db.update(mediaAssets).set({ createdAt: old }).where(eq(mediaAssets.id, assetId));
    }

    const [variant] = await db.select().from(postVariants).where(eq(postVariants.postId, postId));
    await releaseVariantAssets(variant!.id);
    expect(await cleanupAssets()).toBe(0);
    await sweepTempMedia();
    for (const photo of [done, unused, waiting, fresh]) {
      expect(await exists(photo.assetId)).toBe(true);
      expect(store.objects.has(photo.key)).toBe(true);
    }
    expect(store.deletes).toEqual([]);
    expect(store.aborts).toEqual([]);

    const report = await cleanupReport();
    expect(report.cleanupEnabled).toBe(false);
    expect(inReport(report, done.assetId)).toBe('finished');
    expect(inReport(report, unused.assetId)).toBe('unused');
    expect(inReport(report, abandoned)).toBe('unfinished');
    expect(inReport(report, waiting.assetId)).toBeUndefined();
    expect(inReport(report, fresh.assetId)).toBeUndefined();
    expect(report.removable.unused.bytes).toBeGreaterThanOrEqual(PNG.length);

    env.MEDIA_CLEANUP_ENABLED = true;
    await cleanupAssets();
    for (const assetId of [done.assetId, unused.assetId, abandoned]) expect(await exists(assetId)).toBe(false);
    for (const assetId of [waiting.assetId, fresh.assetId]) expect(await exists(assetId)).toBe(true);
  });

  it('still removes what the user deletes while it is off', async () => {
    env.MEDIA_CLEANUP_ENABLED = false;
    const [own, loose] = [await uploaded(), await uploaded()];
    await deletePost(workspaceId, (await draftWith(own.assetId)).id);
    await deleteAsset(workspaceId, loose.assetId);
    expect(await exists(own.assetId)).toBe(false);
    expect(await exists(loose.assetId)).toBe(false);
  });

  it('keeps the file of a target that is on its way, even when its job is not found', async () => {
    const photo = await uploaded();
    const postId = await schedule(photo.assetId, new Date());
    await db.delete(publishJobs).where(eq(publishJobs.postId, postId));
    await cleanupAssets();
    expect(await exists(photo.assetId)).toBe(true);
  });

  it('leaves the files of a post that is deleted while a platform may be downloading them', async () => {
    const photo = await uploaded();
    const postId = await schedule(photo.assetId, new Date());
    await db.update(publishJobs).set({ status: 'running' }).where(eq(publishJobs.postId, postId));
    await deletePost(workspaceId, postId);
    expect(await exists(photo.assetId)).toBe(true);
    expect(store.objects.has(photo.key)).toBe(true);
  });
});

describe("another workspace's file", () => {
  it('cannot be attached to a post, so deleting that post cannot delete the file', async () => {
    const own = workspaceId;
    const [other] = await db
      .insert(workspaces)
      .values({ name: 'Neighbour', slug: `neighbour-${id}`, ownerUserId: userId })
      .returning({ id: workspaces.id });
    let theirs: { assetId: string; key: string };
    try {
      workspaceId = other!.id;
      theirs = await uploaded();
    } finally {
      workspaceId = own;
    }
    const post = await draftWith();
    const input = { workspaceId, postType: 'image' as const, targets: [target([theirs.assetId])] };
    expect((await validateTargets(input))[0]!.issues[0]!.message).toContain('no longer available');
    await expect(
      saveTargets({ ...input, postId: post.id, body: 'Hello', hashtags: [] }),
    ).rejects.toMatchObject({ statusCode: 400 });
    await deletePost(workspaceId, post.id);
    expect(await exists(theirs.assetId)).toBe(true);
    await deleteWorkspace(other!.id);
  });
});

describe('deleting a workspace', () => {
  it('does not leave its files in the bucket', async () => {
    const own = workspaceId;
    const [other] = await db
      .insert(workspaces)
      .values({ name: 'Short-lived', slug: `short-${id}`, ownerUserId: userId })
      .returning({ id: workspaces.id });
    try {
      workspaceId = other!.id;
      const photo = await uploaded();
      await deleteWorkspace(other!.id);
      expect(await exists(photo.assetId)).toBe(false);
      await sweepTempMedia();
      expect(store.objects.has(photo.key)).toBe(false);
    } finally {
      workspaceId = own;
    }
  });
});

describe('a bucket that does not answer', () => {
  it('leaves the deletion for the sweep and never gives up on an upload', async () => {
    const photo = await uploaded();
    store.failDeletes = true;
    await deleteAsset(workspaceId, photo.assetId);
    expect(await exists(photo.assetId)).toBe(false);
    expect(store.objects.has(photo.key)).toBe(true);

    // Far past the attempts after which a temporary copy is left to the bucket's own
    // lifecycle rule: uploads have no such rule.
    await db
      .update(mediaObjects)
      .set({ attempts: env.R2_DELETE_MAX_ATTEMPTS + 5, nextAttemptAt: ago(1000), updatedAt: ago(9 * DAY) })
      .where(eq(mediaObjects.key, photo.key));
    await sweepTempMedia();
    store.failDeletes = false;
    await db
      .update(mediaObjects)
      .set({ nextAttemptAt: ago(1000) })
      .where(eq(mediaObjects.key, photo.key));
    await sweepTempMedia();
    expect(store.objects.has(photo.key)).toBe(false);
  });

  it('keeps an upload whose check could not be made, and finishes it on the next try', async () => {
    const session = await startUpload();
    await sendPart(session.parts[0]!.url, PNG);
    const download = store.downloadToFile;
    store.downloadToFile = async () => {
      throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    };
    const complete = () => completeUpload({ workspaceId, assetId: session.assetId });
    await expect(complete()).rejects.toMatchObject({ statusCode: 503 });

    expect((await getAssetRow(workspaceId, session.assetId)).status).toBe('uploading');
    expect(store.deletes).toEqual([]);
    expect((await resumeUploadSession(workspaceId, session.assetId)).parts).toEqual([]);

    store.downloadToFile = download;
    expect(await complete()).toMatchObject({ status: 'ready', mimeType: 'image/png' });
    expect(store.parts).toHaveLength(1);
  });

  it('finishes an upload whose first completion was never answered', async () => {
    const session = await startUpload();
    await sendPart(session.parts[0]!.url, PNG);
    const join = store.completeMultipartUpload;
    store.completeMultipartUpload = async (input) => {
      await join(input);
      throw Object.assign(new Error('timed out'), { name: 'TimeoutError' });
    };
    const complete = () => completeUpload({ workspaceId, assetId: session.assetId });
    await expect(complete()).rejects.toMatchObject({ statusCode: 503 });

    // R2 has forgotten the upload: it was joined.
    store.completeMultipartUpload = async () => {
      throw Object.assign(new Error('gone'), { name: 'NoSuchUpload' });
    };
    expect((await complete()).status).toBe('ready');
  });
});

describe('an interrupted upload', () => {
  it('continues with only the parts that are missing', async () => {
    const partSize = Math.max(env.UPLOAD_PART_MB, 5) * 1024 * 1024;
    const bytes = Buffer.alloc(partSize * 2 + 10, 7);
    const session = await startUpload(bytes, 'video');
    expect(session.parts.map((part) => part.index)).toEqual([1, 2, 3]);
    await sendPart(session.parts[1]!.url, bytes.subarray(partSize, partSize * 2));

    const resumed = await resumeUploadSession(workspaceId, session.assetId);
    expect(resumed.assetId).toBe(session.assetId);
    expect(resumed.parts.map((part) => part.index)).toEqual([1, 3]);
    await deleteAsset(workspaceId, session.assetId);
    expect(store.aborts).toHaveLength(1);
    expect(await exists(session.assetId)).toBe(false);
  });

  it('has links that last as long as the session, not a quarter of an hour', async () => {
    const session = await startUpload();
    const expiry = Number(new URL(session.parts[0]!.url).searchParams.get('exp')) * 1000;
    expect(expiry - Date.now()).toBeGreaterThan(5 * HOUR);
    expect(Math.abs(expiry - Date.parse(session.expiresAt))).toBeLessThan(5000);
  });

  it('is cleaned up after a day, and not forgotten when the abort fails', async () => {
    const [abandoned, rejected] = [await startUpload(), await startUpload()];
    await sendPart(rejected.parts[0]!.url, Buffer.alloc(PNG.length, 1));
    await completeUpload({ workspaceId, assetId: rejected.assetId }).catch(() => undefined);
    for (const assetId of [abandoned.assetId, rejected.assetId]) {
      await db.update(mediaAssets).set({ createdAt: ago(2 * DAY) }).where(eq(mediaAssets.id, assetId));
    }

    const abort = store.abortMultipartUpload;
    store.abortMultipartUpload = async () => {
      throw new Error('R2 is unreachable');
    };
    await cleanupAssets();
    expect(await exists(rejected.assetId)).toBe(false);
    expect(await exists(abandoned.assetId)).toBe(true);

    store.abortMultipartUpload = abort;
    await cleanupAssets();
    expect(await exists(abandoned.assetId)).toBe(false);
    expect(store.uploads.size).toBe(0);
  });
});

describe('posts and their files', () => {
  it('copies a published post without the files that are gone', async () => {
    const [kept, gone] = [await uploaded(), await uploaded()];
    const source = await draftWith(kept.assetId, gone.assetId);
    await db.delete(mediaAssets).where(eq(mediaAssets.id, gone.assetId));
    const copy = await duplicatePost({ workspaceId, postId: source.id, authorUserId: userId });
    const media = copy.variants.find((variant) => !variant.isOriginal)!.media;
    expect(media.map((item) => item.assetId)).toEqual([kept.assetId]);
  });

  it('refuses to attach a file that was removed', async () => {
    const photo = await uploaded();
    await deleteAsset(workspaceId, photo.assetId);
    await expect(draftWith(photo.assetId)).rejects.toMatchObject({ statusCode: 400 });
  });

  it('remembers the names of files a draft left on the device, until it is published', async () => {
    const localMedia = [{ fileName: 'holiday.mp4', kind: 'video' as const }];
    const draft = await createPost({
      workspaceId,
      authorUserId: userId,
      body: 'Hello',
      hashtags: [],
      socialAccountIds: [],
      targets: [],
      localMedia,
    });
    expect(draft.localMedia).toEqual(localMedia);
    const edited = await updatePost({ workspaceId, postId: draft.id, body: 'Hi', targets: [target([])] });
    expect(edited.localMedia).toEqual(localMedia);

    await saveTargets({
      workspaceId,
      postId: draft.id,
      postType: 'text',
      body: 'Hi',
      hashtags: [],
      targets: [target([])],
    });
    const { posts: found } = await listPosts(workspaceId, { status: 'all', limit: 50 });
    expect(found.find((post) => post.id === draft.id)!.localMedia).toEqual([]);
  });

  it('lists what is being published now, without what is scheduled for later', async () => {
    const [now, later] = [await uploaded(), await uploaded()];
    const current = await schedule(now.assetId, ago(1000));
    const future = await schedule(later.assetId, new Date(Date.now() + DAY));
    const ids = (await listPosts(workspaceId, { status: 'active', limit: 50 })).posts.map((post) => post.id);
    expect(ids).toContain(current);
    expect(ids).not.toContain(future);
  });
});
