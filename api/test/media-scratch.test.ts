/**
 * The scratch directory an upload is probed in.
 *
 * A container can start with an empty temp filesystem, so every test here begins
 * with a MEDIA_TMP_DIR that does not exist. The file check and the database are real;
 * only R2 is replaced, by the in-memory store.
 */
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { memoryMediaStore, type MemoryMediaStore } from './helpers/memory-media-store.js';

vi.hoisted(() => {
  process.env.MEDIA_URL_SECRET = 'test-media-url-secret-test-media-url-secret';
});

const { closeDatabase, db } = await import('../src/db/client.js');
const { users, workspaces } = await import('../src/db/schema.js');
const { env } = await import('../src/env.js');
const { createScratchDir } = await import('../src/media/paths.js');
const { encodePartToken, signPartToken } = await import('../src/media/sign.js');
const { setMediaStore } = await import('../src/media/storage.js');
const { appendPart, completeUpload, createUploadSession, getAssetRow } = await import(
  '../src/services/media.js'
);

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
const id = randomUUID();
const originalRoot = env.MEDIA_TMP_DIR;

let userId = '';
let workspaceId = '';
let base = '';
/** MEDIA_TMP_DIR for the test: two levels below a directory that exists. */
let root = '';
let store: MemoryMediaStore;
/** Where each upload's scratch copy was written. */
let scratchFiles: string[] = [];

/** Everything up to completion: a session and its only part, stored. */
async function uploadParts(body = PNG): Promise<string> {
  const session = await createUploadSession({
    workspaceId,
    userId,
    fileName: 'photo.png',
    mimeType: 'image/png',
    sizeBytes: body.length,
    kind: 'image',
  });
  const exp = Math.floor(Date.now() / 1000) + 600;
  const claims = { assetId: session.assetId, part: 1, exp };
  await appendPart({ token: encodePartToken({ ...claims, sig: signPartToken(claims) }), body });
  return session.assetId;
}

beforeAll(async () => {
  const [user] = await db
    .insert(users)
    .values({ clerkId: `scratch_${id}`, email: `scratch_${id}@example.test` })
    .returning({ id: users.id });
  userId = user!.id;
  const [workspace] = await db
    .insert(workspaces)
    .values({ name: 'Scratch test', slug: `scratch-${id}`, ownerUserId: userId })
    .returning({ id: workspaces.id });
  workspaceId = workspace!.id;
});

beforeEach(async () => {
  base = await mkdtemp(path.join(tmpdir(), 'kinsopa-scratch-test-'));
  root = path.join(base, 'missing', 'kinsopa-media');
  env.MEDIA_TMP_DIR = root;

  scratchFiles = [];
  store = memoryMediaStore();
  const download = store.downloadToFile;
  store.downloadToFile = async (key, destination) => {
    scratchFiles.push(destination);
    return download(key, destination);
  };
  setMediaStore(store);
});

afterEach(async () => {
  setMediaStore(null);
  env.MEDIA_TMP_DIR = originalRoot;
  await rm(base, { recursive: true, force: true });
});

afterAll(async () => {
  await db.delete(workspaces).where(eq(workspaces.id, workspaceId));
  await db.delete(users).where(eq(users.id, userId));
  await closeDatabase();
});

describe('createScratchDir', () => {
  it('creates the missing parent directory', async () => {
    expect(existsSync(root)).toBe(false);
    const dir = await createScratchDir('upload-');
    expect(path.dirname(dir)).toBe(root);
    expect(existsSync(dir)).toBe(true);
  });

  it('gives concurrent callers a directory each', async () => {
    const dirs = await Promise.all(Array.from({ length: 20 }, () => createScratchDir('upload-')));
    expect(new Set(dirs).size).toBe(20);
    expect(await readdir(root)).toHaveLength(20);
  });
});

describe('completing an upload when the scratch root does not exist', () => {
  it('processes the file and removes its scratch copy', async () => {
    const assetId = await uploadParts();
    expect(existsSync(root)).toBe(false);

    const asset = await completeUpload({ workspaceId, assetId });

    expect(asset).toMatchObject({ status: 'ready', mimeType: 'image/png', width: 1, height: 1 });
    expect(scratchFiles).toHaveLength(1);
    expect(path.dirname(path.dirname(scratchFiles[0]!))).toBe(root);
    expect(await readdir(root)).toEqual([]);
  });

  it('removes the scratch copy when the file cannot be processed', async () => {
    const assetId = await uploadParts(Buffer.alloc(PNG.length, 1));

    await expect(completeUpload({ workspaceId, assetId })).rejects.toThrow();

    expect(scratchFiles).toHaveLength(1);
    expect(await readdir(root)).toEqual([]);
    expect((await getAssetRow(workspaceId, assetId)).status).toBe('failed');
  });

  it('removes a partial scratch copy when the download breaks off', async () => {
    const assetId = await uploadParts();
    const download = store.downloadToFile;
    store.downloadToFile = async (key, destination) => {
      await download(key, destination);
      throw new Error('connection reset');
    };

    await expect(completeUpload({ workspaceId, assetId })).rejects.toThrow();

    expect(scratchFiles).toHaveLength(1);
    expect(await readdir(root)).toEqual([]);
  });

  it('keeps concurrent uploads apart, even when one of them fails', async () => {
    const good = await Promise.all(Array.from({ length: 4 }, () => uploadParts()));
    const bad = await uploadParts(Buffer.alloc(PNG.length, 1));
    const ids = [...good, bad];

    // No upload goes on until all of them hold a scratch copy at the same time.
    let release = (): void => {};
    const allDownloaded = new Promise<void>((resolve) => (release = resolve));
    let downloaded = 0;
    const download = store.downloadToFile;
    store.downloadToFile = async (key, destination) => {
      const found = await download(key, destination);
      downloaded += 1;
      if (downloaded === ids.length) release();
      await allDownloaded;
      return found;
    };

    const results = await Promise.allSettled(
      ids.map((assetId) => completeUpload({ workspaceId, assetId })),
    );

    expect(results.map((result) => result.status)).toEqual([
      ...good.map(() => 'fulfilled'),
      'rejected',
    ]);
    expect(new Set(scratchFiles.map((file) => path.dirname(file))).size).toBe(ids.length);
    expect(await readdir(root)).toEqual([]);
  });
});
