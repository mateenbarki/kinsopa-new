/**
 * Cloudflare R2 as the publishing media store.
 *
 * Three layers are checked here:
 *
 * - the S3 commands the store sends (one streamed PUT, a presigned GET, an
 *   idempotent DELETE) — against a fake client, so nothing leaves the process;
 * - the lifecycle bookkeeping — one object shared by several destinations, kept
 *   until the last of them is done, deleted on expiry, retried when the bucket
 *   refuses a delete;
 * - handing a stored file to a platform — a compatible one as it is, one that would need
 *   a conversion not at all, and another workspace's is a 404.
 */
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DeleteObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { eq, inArray } from 'drizzle-orm';
import { closeDatabase, db } from '../src/db/client.js';
import {
  mediaAssets,
  mediaObjectRefs,
  mediaObjects,
  postVariants,
  posts,
  publishJobs,
  socialAccounts,
  users,
  workspaces,
} from '../src/db/schema.js';
import { env, type R2Config } from '../src/env.js';
import { createR2Store } from '../src/media/r2.js';
import {
  createMediaStore,
  originalObjectKey,
  setMediaStore,
} from '../src/media/storage.js';
import {
  releaseJobObjects,
  sweepTempMedia,
} from '../src/publish/media-lifecycle.js';
import {
  appendPart,
  completeUpload,
  createUploadSession,
  publishableAsset,
} from '../src/services/media.js';
import { encodePartToken, signPartToken } from '../src/media/sign.js';
import { memoryMediaStore, type MemoryMediaStore } from './helpers/memory-media-store.js';

const run = promisify(execFile);
const id = randomUUID();
const store: MemoryMediaStore = memoryMediaStore();

const r2Config: R2Config = {
  accountId: 'account-1234',
  accessKeyId: 'access-key-id',
  secretAccessKey: 'super-secret-value',
  bucket: 'kinsopa-media-temp',
  endpoint: 'https://account-1234.r2.cloudflarestorage.com',
};

const state = {
  userId: '',
  workspaceId: '',
  otherWorkspaceId: '',
  accountId: '',
  postId: '',
  variantId: '',
  assetId: '',
  otherAssetId: '',
  /** A WebP: neither Facebook nor Instagram takes it as it is. */
  webpAssetId: '',
  dir: '',
  imagePath: '',
  imageSize: 0,
};

/** One publish job, the way the engine would have created it. */
async function createJob(
  postId: string,
  variantId: string,
  status: 'queued' | 'running' | 'succeeded' | 'failed',
): Promise<string> {
  const [job] = await db
    .insert(publishJobs)
    .values({
      workspaceId: state.workspaceId,
      postId,
      variantId,
      socialAccountId: state.accountId,
      idempotencyKey: `${variantId}:${randomUUID()}`,
      status,
    })
    .returning({ id: publishJobs.id });
  return job!.id;
}

/**
 * A post of its own per lifecycle case: the sweep holds an object back while any
 * job of the same post is still queued, so tests must not share one.
 */
async function newPost(): Promise<{ postId: string; variantId: string }> {
  const [post] = await db
    .insert(posts)
    .values({ workspaceId: state.workspaceId, authorUserId: state.userId, body: 'R2 post' })
    .returning({ id: posts.id });
  const [variant] = await db
    .insert(postVariants)
    .values({
      postId: post!.id,
      socialAccountId: state.accountId,
      body: 'R2 post',
      hashtags: [],
      media: [],
      options: { postType: 'image' },
    })
    .returning({ id: postVariants.id });
  return { postId: post!.id, variantId: variant!.id };
}

/** A temporary copy as earlier versions of the API left it, held by some jobs. */
async function legacyCopy(
  key: string,
  input: { postId: string; holders: string[]; expiresAt?: Date },
): Promise<void> {
  store.objects.set(key, Buffer.from('bytes'));
  const [object] = await db
    .insert(mediaObjects)
    .values({
      workspaceId: state.workspaceId,
      assetId: state.assetId,
      postId: input.postId,
      jobId: input.holders[0]!,
      key,
      profile: 'legacy',
      mime: 'image/jpeg',
      sizeBytes: 512,
      state: 'stored',
      expiresAt: input.expiresAt ?? new Date(Date.now() + 24 * 60 * 60_000),
    })
    .returning({ id: mediaObjects.id });
  await db
    .insert(mediaObjectRefs)
    .values(input.holders.map((publishJobId) => ({ objectId: object!.id, publishJobId, state: 'held' as const })));
}

async function objectRow(key: string) {
  const rows = await db.select().from(mediaObjects).where(eq(mediaObjects.key, key)).limit(1);
  return rows[0]!;
}

async function insertAsset(input: {
  workspaceId: string;
  assetId: string;
  width: number;
  height: number;
  file?: string;
  mime?: string;
}): Promise<string> {
  const file = input.file ?? state.imagePath;
  const key = originalObjectKey(input.workspaceId, input.assetId);
  await db.insert(mediaAssets).values({
    id: input.assetId,
    workspaceId: input.workspaceId,
    userId: state.userId,
    kind: 'image',
    fileName: 'photo.jpg',
    mime: input.mime ?? 'image/jpeg',
    sizeBytes: (await stat(file)).size,
    storageKey: key,
    width: input.width,
    height: input.height,
    status: 'ready',
  });
  store.objects.set(key, await readFile(file));
  return key;
}

beforeAll(async () => {
  state.dir = await mkdtemp(path.join(tmpdir(), 'kinsopa-r2-test-'));
  state.imagePath = path.join(state.dir, 'photo.jpg');
  await run('ffmpeg', [
    '-y',
    '-f',
    'lavfi',
    '-i',
    'testsrc=size=1200x1500:rate=1',
    '-frames:v',
    '1',
    path.join(state.dir, 'photo.png'),
  ]);
  await run('ffmpeg', ['-y', '-i', path.join(state.dir, 'photo.png'), state.imagePath]);
  state.imageSize = (await stat(state.imagePath)).size;

  const [user] = await db
    .insert(users)
    .values({ clerkId: `r2_${id}`, email: `r2_${id}@example.test` })
    .returning({ id: users.id });
  state.userId = user!.id;

  const [workspace] = await db
    .insert(workspaces)
    .values({ name: 'R2 test', slug: `r2-${id}`, ownerUserId: state.userId })
    .returning({ id: workspaces.id });
  state.workspaceId = workspace!.id;

  const [other] = await db
    .insert(workspaces)
    .values({ name: 'Other', slug: `r2-other-${id}`, ownerUserId: state.userId })
    .returning({ id: workspaces.id });
  state.otherWorkspaceId = other!.id;

  const [account] = await db
    .insert(socialAccounts)
    .values({
      workspaceId: state.workspaceId,
      platform: 'facebook',
      externalId: `page-${id}`,
      displayName: 'R2 test page',
      status: 'connected',
    })
    .returning({ id: socialAccounts.id });
  state.accountId = account!.id;

  const [post] = await db
    .insert(posts)
    .values({ workspaceId: state.workspaceId, authorUserId: state.userId, body: 'R2 post' })
    .returning({ id: posts.id });
  state.postId = post!.id;

  const [variant] = await db
    .insert(postVariants)
    .values({
      postId: state.postId,
      socialAccountId: state.accountId,
      body: 'R2 post',
      hashtags: [],
      media: [],
      options: { postType: 'image' },
    })
    .returning({ id: postVariants.id });
  state.variantId = variant!.id;

  state.assetId = randomUUID();
  await insertAsset({
    workspaceId: state.workspaceId,
    assetId: state.assetId,
    width: 1200,
    height: 1500,
  });

  state.otherAssetId = randomUUID();
  await insertAsset({
    workspaceId: state.otherWorkspaceId,
    assetId: state.otherAssetId,
    width: 1200,
    height: 1500,
  });

  const webp = path.join(state.dir, 'photo.webp');
  await run('ffmpeg', ['-y', '-i', path.join(state.dir, 'photo.png'), webp]);
  state.webpAssetId = randomUUID();
  await insertAsset({
    workspaceId: state.workspaceId,
    assetId: state.webpAssetId,
    width: 1200,
    height: 1500,
    file: webp,
    mime: 'image/webp',
  });

  setMediaStore(store);
});

afterAll(async () => {
  setMediaStore(null);
  await db.delete(workspaces).where(inArray(workspaces.id, [state.workspaceId, state.otherWorkspaceId]));
  await db.delete(users).where(eq(users.id, state.userId));
  if (state.dir) await rm(state.dir, { recursive: true, force: true });
  await closeDatabase();
});

describe('the R2 store', () => {
  it('streams an upload into the private bucket with no public caching', async () => {
    const sent: { constructor: { name: string }; input: Record<string, unknown> }[] = [];
    const client = {
      send: async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
        sent.push(command);
        return {};
      },
    } as unknown as S3Client;

    const r2 = createR2Store(r2Config, client);
    await r2.putFile({
      key: 'tmp/workspaces/ws/jobs/job/asset/v1-image-jpeg-1440-rauto-auto.jpg',
      filePath: state.imagePath,
      mime: 'image/jpeg',
      sizeBytes: state.imageSize,
    });

    expect(sent).toHaveLength(1);
    const [command] = sent;
    expect(command!.constructor.name).toBe('PutObjectCommand');
    expect(command!.input.Bucket).toBe('kinsopa-media-temp');
    expect(command!.input.ContentType).toBe('image/jpeg');
    expect(command!.input.ContentLength).toBe(state.imageSize);
    expect(command!.input.CacheControl).toBe('private, no-store');
    // A stream, not a buffer: a 250 MB video is never held in memory.
    expect(command!.input.Body).not.toBeInstanceOf(Buffer);
  });

  it('signs a download link that carries an expiry and no secret', async () => {
    const r2 = createR2Store(r2Config);
    const url = await r2.presignGet('tmp/workspaces/ws/jobs/job/asset/render.jpg', 3600);

    expect(url.startsWith('https://')).toBe(true);
    expect(url).toContain('tmp/workspaces/ws/jobs/job/asset/render.jpg');
    expect(url).toContain('X-Amz-Expires=3600');
    expect(url).toContain('X-Amz-Signature=');
    // The secret never leaves the process. `X-Amz-Credential` names the access
    // key id, which is an identifier, not a credential.
    expect(url).not.toContain(r2Config.secretAccessKey);
  });

  it('treats deleting a key that is already gone as success', async () => {
    const missing = {
      send: async () => {
        const error = new Error('The specified key does not exist.') as Error & {
          name: string;
          $metadata: { httpStatusCode: number };
        };
        error.name = 'NoSuchKey';
        error.$metadata = { httpStatusCode: 404 };
        throw error;
      },
    } as unknown as S3Client;

    await expect(createR2Store(r2Config, missing).deleteObject('tmp/gone.jpg')).resolves.toBeUndefined();

    const sent: unknown[] = [];
    const present = {
      send: async (command: unknown) => {
        sent.push(command);
        return {};
      },
    } as unknown as S3Client;
    await createR2Store(r2Config, present).deleteObject('tmp/there.jpg');
    expect((sent[0] as DeleteObjectCommand).input.Key).toBe('tmp/there.jpg');
  });
});

describe('handing a stored file to a platform', () => {
  const ask = (assetId: string, platform: 'facebook' | 'instagram' | 'tiktok') =>
    publishableAsset({
      workspaceId: state.workspaceId,
      assetId,
      platform,
      postType: 'image',
      kind: 'image',
      fit: null,
    });

  it('gives every destination the upload itself, through a link that outlives a slow download', async () => {
    const key = originalObjectKey(state.workspaceId, state.assetId);
    for (const platform of ['facebook', 'instagram'] as const) {
      const media = await ask(state.assetId, platform);
      expect(media).toMatchObject({ key, mime: 'image/jpeg', width: 1200 });
      expect(media.url).toContain(`r2.example/${key}`);
    }
    expect(store.puts).toHaveLength(0);
    expect(store.presigns.at(-1)!.ttl).toBe(env.MEDIA_SIGNED_URL_TTL_SECONDS);
    expect(env.MEDIA_SIGNED_URL_TTL_SECONDS).toBeGreaterThanOrEqual(3600);
  });

  it('refuses a file the platform would not take, and makes nothing of it', async () => {
    const before = store.objects.size;
    await expect(ask(state.webpAssetId, 'instagram')).rejects.toMatchObject({
      statusCode: 422,
      code: 'preparation_required',
      message: expect.stringContaining('on your device'),
    });
    expect(store.puts).toHaveLength(0);
    expect(store.objects.size).toBe(before);
    expect((await ask(state.webpAssetId, 'tiktok').catch((error) => error)).code).toBe('preparation_required');
  });

  it("does not find another workspace's file", async () => {
    await expect(ask(state.otherAssetId, 'facebook')).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe('copies earlier versions left behind', () => {
  it('keeps the object while another destination still needs it', async () => {
    const post = await newPost();
    const jobA = await createJob(post.postId, post.variantId, 'succeeded');
    const jobB = await createJob(post.postId, post.variantId, 'queued');
    const key = `tmp/workspaces/${state.workspaceId}/jobs/${jobA}/${state.assetId}/shared.jpg`;
    await legacyCopy(key, { postId: post.postId, holders: [jobA, jobB] });

    // One destination finished; the other has not started and will reuse the file.
    await releaseJobObjects(jobA);
    expect(store.objects.has(key)).toBe(true);
    expect((await objectRow(key)).state).toBe('stored');

    await db.update(publishJobs).set({ status: 'succeeded' }).where(eq(publishJobs.id, jobB));
    await releaseJobObjects(jobB);

    expect(store.objects.has(key)).toBe(false);
    expect((await objectRow(key)).state).toBe('deleted');
  });

  it('retries a failed deletion instead of losing the object', async () => {
    const post = await newPost();
    const job = await createJob(post.postId, post.variantId, 'failed');
    const key = `tmp/workspaces/${state.workspaceId}/jobs/${job}/${state.assetId}/retry.jpg`;
    await legacyCopy(key, { postId: post.postId, holders: [job] });

    store.failDeletes = true;
    await releaseJobObjects(job);

    const failed = await objectRow(key);
    expect(failed.state).toBe('failed');
    expect(failed.attempts).toBe(1);
    expect(failed.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now());
    expect(failed.lastError).toContain('unreachable');
    expect(store.objects.has(key)).toBe(true);

    // The bucket comes back; the sweep picks the retry up when it is due.
    store.failDeletes = false;
    await db
      .update(mediaObjects)
      .set({ nextAttemptAt: new Date(Date.now() - 1000) })
      .where(eq(mediaObjects.id, failed.id));

    const swept = await sweepTempMedia(undefined, 20);
    expect(swept.deleted).toBeGreaterThanOrEqual(1);
    expect(store.objects.has(key)).toBe(false);
    expect((await objectRow(key)).state).toBe('deleted');
  });

  it('deletes at the 24-hour window even when a destination still holds it', async () => {
    const post = await newPost();
    const job = await createJob(post.postId, post.variantId, 'running');
    const key = `tmp/workspaces/${state.workspaceId}/jobs/${job}/${state.assetId}/stuck.jpg`;
    // The provider never confirmed and the window closed: Cloudflare would have
    // removed the object at this age anyway, so the bookkeeping follows.
    await legacyCopy(key, {
      postId: post.postId,
      holders: [job],
      expiresAt: new Date(Date.now() - 1000),
    });

    await sweepTempMedia(undefined, 20);
    expect(store.objects.has(key)).toBe(false);
    expect((await objectRow(key)).state).toBe('deleted');
  });
});

describe('an upload', () => {
  it('goes into the bucket as a multipart upload, with nothing staged on disk', async () => {
    const bytes = await readFile(state.imagePath);
    const session = await createUploadSession({
      workspaceId: state.workspaceId,
      userId: state.userId,
      fileName: 'photo.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: bytes.length,
      kind: 'image',
    });

    const upload = [...store.uploads.values()].find(
      (candidate) => candidate.key === originalObjectKey(state.workspaceId, session.assetId),
    );
    expect(upload?.mime).toBe('image/jpeg');
    expect(store.puts.some((put) => put.key === upload?.key)).toBe(false);

    const exp = Math.floor(Date.now() / 1000) + 600;
    const token = encodePartToken({
      assetId: session.assetId,
      part: 1,
      exp,
      sig: signPartToken({ assetId: session.assetId, part: 1, exp }),
    });
    await appendPart({ token, body: bytes });

    const asset = await completeUpload({
      workspaceId: state.workspaceId,
      assetId: session.assetId,
    });

    expect(asset.status).toBe('ready');
    expect(asset.width).toBe(1200);
    expect(asset.height).toBe(1500);
    // The object the bucket holds is exactly the file that was uploaded, and the
    // multipart upload it arrived through is closed.
    const stored = store.objects.get(originalObjectKey(state.workspaceId, session.assetId));
    expect(stored?.equals(bytes)).toBe(true);
    expect(store.uploads.size).toBe(0);

    await db.delete(mediaAssets).where(eq(mediaAssets.id, session.assetId));
  });
});

describe('without a bucket', () => {
  it('refuses the store instead of falling back to local disk', () => {
    // A missing configuration is an error, not a directory on this host: the
    // server that used to write under MEDIA_DIR returned provider links nothing
    // could fetch.
    expect(() => createMediaStore(null)).toThrow(/not configured/);
    expect(() => createMediaStore(null)).toThrow(
      expect.objectContaining({ statusCode: 503, code: 'media_storage_unavailable' }),
    );
  });
});
