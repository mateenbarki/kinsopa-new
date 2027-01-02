/**
 * What the API checks itself about an upload, over HTTP. The client here sends whatever
 * it likes as the file's metadata: none of it may change an answer.
 */
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { mediaFixture } from './helpers/media-fixtures.js';
import { memoryMediaStore } from './helpers/memory-media-store.js';

vi.hoisted(() => {
  process.env.MEDIA_URL_SECRET = 'test-media-url-secret-test-media-url-secret';
});

const { buildApp } = await import('../src/app.js');
const { closeDatabase, db } = await import('../src/db/client.js');
const { mediaAssets, users, workspaces } = await import('../src/db/schema.js');
const { seedPlans } = await import('../src/db/seed.js');
const { originalObjectKey, setMediaStore } = await import('../src/media/storage.js');
const { maxUploadBytes, publishableAsset } = await import('../src/services/media.js');
const { setComplimentaryAccess } = await import('../src/services/subscriptions.js');
const { upsertUserFromClerk } = await import('../src/services/users.js');

const people = { owner: `upload_owner_${randomUUID()}`, stranger: `upload_stranger_${randomUUID()}` };
const store = memoryMediaStore();
let signedIn: keyof typeof people = 'owner';
let app: FastifyInstance;
let workspaceId = '';
let strangersWorkspaceId = '';
let jpeg: Buffer;

/** What a browser could claim to have found: a small, perfect JPEG of somebody else's. */
const forged = () => {
  const facts = {
    kind: 'image', mimeType: 'image/jpeg', sizeBytes: 10, width: 1080, height: 1080,
    durationSec: 5, videoCodec: 'h264', audioCodec: 'aac', fps: 30, indexFirst: true,
  };
  return {
    ...facts, facts, metadata: { probe: facts }, probe: facts, status: 'ready',
    workspaceId: strangersWorkspaceId, storageKey: 'media/other', userId: randomUUID(),
  };
};

const call = (method: 'GET' | 'POST' | 'DELETE', url: string, payload?: object) =>
  app.inject({ method, url, ...(payload ? { payload } : {}) });
const begin = (input: object, workspace = workspaceId) =>
  call('POST', `/v1/workspaces/${workspace}/media`, {
    ...forged(), fileName: 'photo.jpg', mimeType: 'image/jpeg', kind: 'image', ...input,
  });
const send = (url: string, payload: Buffer) =>
  app.inject({
    method: 'PUT', url: `/v1/media/part${new URL(url).search}`, payload,
    headers: { 'content-type': 'application/octet-stream' },
  });
const complete = (assetId: string, workspace = workspaceId) =>
  call('POST', `/v1/workspaces/${workspace}/media/${assetId}/complete`, forged());
const rowOf = async (assetId: string) =>
  (await db.select().from(mediaAssets).where(eq(mediaAssets.id, assetId)))[0];

async function upload(bytes: Buffer, declared: object = {}) {
  const { assetId, parts } = (await begin({ sizeBytes: bytes.length, ...declared })).json();
  expect((await send(parts[0].url, bytes)).statusCode).toBe(200);
  return { assetId, done: await complete(assetId) };
}

beforeAll(async () => {
  setMediaStore(store);
  await seedPlans();
  jpeg = await readFile(mediaFixture('photo.jpg'));
  app = await buildApp({ logger: false, resolveUserId: async () => people[signedIn] });
  for (const clerkId of Object.values(people)) {
    await upsertUserFromClerk({ clerkId, email: `${clerkId}@example.test`, name: null, imageUrl: null });
    await setComplimentaryAccess(`${clerkId}@example.test`, true);
  }
  const create = async () => (await call('POST', '/v1/workspaces', { name: 'Uploads' })).json().workspace.id;
  workspaceId = await create();
  signedIn = 'stranger';
  strangersWorkspaceId = await create();
  signedIn = 'owner';
});

afterAll(async () => {
  setMediaStore(null);
  await db.delete(workspaces).where(inArray(workspaces.id, [workspaceId, strangersWorkspaceId]));
  await db.delete(users).where(inArray(users.clerkId, Object.values(people)));
  await app.close();
  await closeDatabase();
});

describe('what the file is', () => {
  it('is what its bytes say, not what the client sends along', async () => {
    const { assetId, done } = await upload(jpeg);
    expect(done.json().asset).toMatchObject({
      status: 'ready', mimeType: 'image/jpeg', width: 1200, height: 1500, sizeBytes: jpeg.length,
      durationSec: null, videoCodec: null, audioCodec: null,
    });
    expect(await rowOf(assetId)).toMatchObject({
      workspaceId, storageKey: originalObjectKey(workspaceId, assetId),
      metadata: { probe: { fps: null, indexFirst: null } },
    });
  });

  it.each([
    ['a web page', Buffer.from('<!doctype html><script>alert(document.cookie)</script>')],
    ['a PDF', Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n')],
    ['a script behind a JPEG signature', Buffer.from('\xff\xd8\xff<script>alert(1)</script>', 'latin1')],
  ])('refuses %s that is declared a JPEG, and keeps nothing of it', async (_name, bytes) => {
    const { assetId, done } = await upload(bytes);
    expect(done.statusCode).toBe(400);
    expect(await rowOf(assetId)).toMatchObject({ status: 'failed' });
    expect(store.objects.has(originalObjectKey(workspaceId, assetId))).toBe(false);
    // Asking again does not help.
    expect((await complete(assetId)).statusCode).toBe(400);
  });

  it('refuses a video that is declared a picture', async () => {
    const { done } = await upload(await readFile(mediaFixture('fast.mp4')));
    expect(done.statusCode).toBe(400);
    expect(done.body).toContain('not an image');
  });

  it('decides what can be published, whatever the client said it was', async () => {
    const { assetId, done } = await upload(await readFile(mediaFixture('late.mov')), {
      fileName: 'perfect.mp4', mimeType: 'video/mp4', kind: 'video',
    });
    expect(done.json().asset).toMatchObject({ status: 'ready', mimeType: 'video/quicktime' });
    await expect(
      publishableAsset({ workspaceId, assetId, platform: 'instagram', postType: 'video', kind: 'video', fit: null }),
    ).rejects.toMatchObject({ statusCode: 422, code: 'preparation_required' });
  });
});

describe('how large it is', () => {
  it('refuses a file over the limit before a byte is sent', async () => {
    const before = store.uploads.size;
    const response = await begin({ sizeBytes: maxUploadBytes() + 1 });
    expect(response.statusCode).toBe(400);
    expect(response.body).toContain('the limit is');
    expect(store.uploads.size).toBe(before);
  });

  it('refuses more bytes than were declared', async () => {
    const { assetId, parts } = (await begin({ sizeBytes: 10 })).json();
    await send(parts[0].url, jpeg);
    const done = await complete(assetId);
    expect(done.statusCode).toBe(400);
    expect(done.body).toContain('bytes, but the file is 10 bytes');
    expect(store.objects.has(originalObjectKey(workspaceId, assetId))).toBe(false);
  });

  it('refuses fewer bytes than were declared, and an upload with a part missing', async () => {
    const short = (await begin({ sizeBytes: jpeg.length })).json();
    expect((await complete(short.assetId)).body).toContain('has not arrived yet');
    await send(short.parts[0].url, jpeg.subarray(0, -1));
    expect((await complete(short.assetId)).body).toContain('Upload it again');
    expect(await rowOf(short.assetId)).toMatchObject({ status: 'failed' });
  });

  it('refuses a part that is larger than a part can be', async () => {
    const { parts, partSize } = (await begin({ sizeBytes: 10 })).json();
    expect((await send(parts[0].url, Buffer.alloc(partSize + 1))).statusCode).toBe(400);
    expect((await send(parts[0].url, Buffer.alloc(partSize + 4096))).statusCode).toBe(413);
  });
});

describe('whose it is', () => {
  it('lets nobody upload into, finish or read from a workspace that is not theirs', async () => {
    const { assetId, parts } = (await begin({ sizeBytes: jpeg.length })).json();
    await send(parts[0].url, jpeg);
    signedIn = 'stranger';
    try {
      const refused = [
        await begin({ sizeBytes: jpeg.length }),
        await complete(assetId),
        await complete(assetId, strangersWorkspaceId),
        await call('GET', `/v1/workspaces/${strangersWorkspaceId}/media/${assetId}/source`),
        await call('DELETE', `/v1/workspaces/${strangersWorkspaceId}/media/${assetId}`),
      ];
      for (const response of refused) expect([403, 404]).toContain(response.statusCode);
    } finally {
      signedIn = 'owner';
    }
    expect(await rowOf(assetId)).toMatchObject({ status: 'uploading', workspaceId });
    expect((await complete(assetId)).json().asset.status).toBe('ready');
  });

  it('takes a part only with the signature made for it', async () => {
    const mine = (await begin({ sizeBytes: jpeg.length })).json();
    const other = (await begin({ sizeBytes: jpeg.length })).json();
    const link = new URL(mine.parts[0].url);
    link.searchParams.set('assetId', other.assetId);
    expect((await send(link.toString(), jpeg)).statusCode).toBeGreaterThanOrEqual(400);
    expect((await complete(other.assetId)).body).toContain('has not arrived yet');
  });
});
