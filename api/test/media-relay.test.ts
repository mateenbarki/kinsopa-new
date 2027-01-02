/**
 * The links TikTok fetches photos from, over a real socket: what it is sent is what its
 * downloader would see.
 */
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { memoryMediaStore } from './helpers/memory-media-store.js';

vi.hoisted(() => {
  process.env.MEDIA_URL_SECRET = 'test-media-url-secret-test-media-url-secret';
});
const { buildApp } = await import('../src/app.js');
const { closeDatabase, db } = await import('../src/db/client.js');
const { mediaAssets, users, workspaces } = await import('../src/db/schema.js');
const { env } = await import('../src/env.js');
const { parseRange } = await import('../src/media/send.js');
const { mediaPublicUrl, mediaRelayUrl, partUploadUrl } = await import('../src/media/sign.js');
const { originalObjectKey, setMediaStore } = await import('../src/media/storage.js');
const { tiktokAdapter } = await import('../src/publish/adapters/tiktok.js');
const { publishableAsset } = await import('../src/services/media.js');

const id = randomUUID();
const bytes = Buffer.from(Array.from({ length: 100_000 }, (_, index) => index % 251));
const store = memoryMediaStore();
let app: FastifyInstance;
let origin = '';
let workspaceId = '';
let otherWorkspaceId = '';
let assetId = '';

/** The same link on the address this test listens on. */
const here = (url: string) => origin + url.slice(new URL(url).origin.length);
const relay = () => here(mediaRelayUrl({ workspaceId, assetId }));
const fetchRelay = (url = relay(), init: RequestInit = {}) => fetch(url, { redirect: 'manual', ...init });

beforeAll(async () => {
  env.API_PUBLIC_URL = 'https://api.kinsopa.com/';
  env.MEDIA_PUBLIC_BASE = 'https://app.kinsopa.com/api';
  setMediaStore(store);
  app = await buildApp({ logger: false });
  await app.listen({ port: 0, host: '127.0.0.1' });
  origin = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;

  const [user] = await db
    .insert(users)
    .values({ clerkId: `relay_${id}`, email: `relay_${id}@example.test` })
    .returning({ id: users.id });
  const made = await db
    .insert(workspaces)
    .values(['a', 'b'].map((name) => ({ name, slug: `relay-${name}-${id}`, ownerUserId: user!.id })))
    .returning({ id: workspaces.id });
  [workspaceId, otherWorkspaceId] = [made[0]!.id, made[1]!.id];
  assetId = randomUUID();
  const storageKey = originalObjectKey(workspaceId, assetId);
  await db.insert(mediaAssets).values({
    id: assetId, workspaceId, userId: user!.id, kind: 'image', fileName: 'p.jpg', mime: 'image/jpeg',
    sizeBytes: bytes.length, storageKey, width: 1000, height: 1000, status: 'ready', metadata: { probe: {} },
  });
  store.objects.set(storageKey, bytes);
});

afterAll(async () => {
  setMediaStore(null);
  await db.delete(workspaces).where(inArray(workspaces.id, [workspaceId, otherWorkspaceId]));
  await db.delete(users).where(eq(users.clerkId, `relay_${id}`));
  await app.close();
  await closeDatabase();
});

describe('a relay link', () => {
  it('sends the whole photo, without a cookie, a redirect or a length left out', async () => {
    const response = await fetchRelay();
    expect(response.status).toBe(200);
    expect(response.headers.get('location')).toBeNull();
    expect(response.headers.get('content-type')).toBe('image/jpeg');
    expect(response.headers.get('content-length')).toBe(String(bytes.length));
    expect(response.headers.get('accept-ranges')).toBe('bytes');
    expect(Buffer.from(await response.arrayBuffer()).equals(bytes)).toBe(true);
  });

  it('answers a HEAD without reading the bucket', async () => {
    const open = vi.spyOn(store, 'getStream');
    const response = await fetchRelay(relay(), { method: 'HEAD' });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-length')).toBe(String(bytes.length));
    expect(response.headers.get('content-type')).toBe('image/jpeg');
    expect(open).not.toHaveBeenCalled();
    open.mockRestore();
  });

  it.each([
    ['bytes=0-99', 0, 99],
    ['bytes=99990-', 99_990, 99_999],
    ['bytes=-10', 99_990, 99_999],
    ['bytes=99990-500000', 99_990, 99_999],
  ])('sends only %s', async (range, start, end) => {
    const response = await fetchRelay(relay(), { headers: { range } });
    expect(response.status).toBe(206);
    expect(response.headers.get('content-range')).toBe(`bytes ${start}-${end}/${bytes.length}`);
    expect(response.headers.get('content-length')).toBe(String(end - start + 1));
    expect(Buffer.from(await response.arrayBuffer()).equals(bytes.subarray(start, end + 1))).toBe(true);
  });

  it('refuses a range past the end and ignores one it does not support', async () => {
    const past = await fetchRelay(relay(), { headers: { range: 'bytes=200000-' } });
    expect(past.status).toBe(416);
    expect(past.headers.get('content-range')).toBe(`bytes */${bytes.length}`);
    expect(parseRange('bytes=0-1,5-9', 100)).toBeNull();
    expect(parseRange('items=0-1', 100)).toBeNull();
    expect(parseRange('bytes=-0', 100)).toBe('invalid');
  });

  it('is on the API’s own domain and lives longer than TikTok may take', () => {
    const link = new URL(mediaRelayUrl({ workspaceId, assetId }));
    expect(link.href.startsWith('https://api.kinsopa.com/v1/media/relay/')).toBe(true);
    expect(Number(link.searchParams.get('exp')) - Date.now() / 1000).toBeGreaterThan(5.9 * 3600);

    const configured = env.MEDIA_SIGNED_URL_TTL_SECONDS;
    env.MEDIA_SIGNED_URL_TTL_SECONDS = 60;
    const short = new URL(mediaRelayUrl({ workspaceId, assetId }));
    env.MEDIA_SIGNED_URL_TTL_SECONDS = configured;
    expect(Number(short.searchParams.get('exp')) - Date.now() / 1000).toBeGreaterThan(3600);
  });

  it('opens nothing else, and nothing once it has expired', async () => {
    const good = new URL(relay());
    const changed = (edit: (url: URL) => void) => {
      const url = new URL(good);
      edit(url);
      return url.href;
    };
    const refused = [
      changed((url) => url.searchParams.delete('sig')),
      changed((url) => url.searchParams.set('exp', String(Number(url.searchParams.get('exp')) + 1))),
      changed((url) => (url.pathname = url.pathname.replace(assetId, randomUUID()))),
      changed((url) => (url.pathname = url.pathname.replace(workspaceId, otherWorkspaceId))),
      // The app's own links are signed for something else.
      changed((url) => (url.search = new URL(mediaPublicUrl({ assetId, variant: 'original' })).search)),
      changed((url) => (url.search = new URL(partUploadUrl({ assetId, part: 1 })).search)),
    ];
    for (const url of refused) expect((await fetchRelay(url)).status).toBe(403);

    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 7 * 3600_000 });
    try {
      expect((await fetchRelay(good.href)).status).toBe(403);
    } finally {
      vi.useRealTimers();
    }
  });

  it('cannot reach a file through another workspace, even when it is signed', async () => {
    const wrong = here(mediaRelayUrl({ workspaceId: otherWorkspaceId, assetId }));
    expect((await fetchRelay(wrong)).status).toBe(404);
  });
});

describe('a TikTok photo post', () => {
  const ask = (platform: 'tiktok' | 'instagram') =>
    publishableAsset({ workspaceId, assetId, platform, postType: 'image', kind: 'image', fit: null });
  const publish = async (url: string) => {
    const sent: { url: string; body: Record<string, never> }[] = [];
    vi.stubGlobal('fetch', async (to: string, init: RequestInit) => {
      sent.push({ url: to, body: JSON.parse(String(init.body)) });
      const data = to.includes('creator_info')
        ? { privacy_level_options: ['SELF_ONLY'], creator_username: 'me' }
        : to.includes('status')
          ? { status: 'PUBLISH_COMPLETE' }
          : { publish_id: 'p-1' };
      return new Response(JSON.stringify({ data, error: { code: 'ok' } }));
    });
    try {
      const result = await tiktokAdapter.publish({
        token: 't', caption: 'Hi', postType: 'image', options: { privacyLevel: 'SELF_ONLY' },
        bundle: {}, account: {}, hashtags: [], log: { info() {}, warn() {} },
        media: [{ kind: 'image', url, mime: 'image/jpeg' }],
      } as never);
      return { result, sent };
    } finally {
      vi.unstubAllGlobals();
    }
  };

  it('gives TikTok the relay link and everyone else the bucket’s', async () => {
    const { url } = await ask('tiktok');
    expect(url).toContain('https://api.kinsopa.com/v1/media/relay/');
    expect((await ask('instagram')).url).toContain('r2.example');

    const { result, sent } = await publish(url);
    expect(result.state).toBe('published');
    const init = sent.find((call) => call.url.endsWith('/content/init/'))!;
    expect(init.body).toMatchObject({ source_info: { source: 'PULL_FROM_URL', photo_images: [url] } });
  });

  it('is refused before TikTok is asked when this server has no public HTTPS address', async () => {
    const { result, sent } = await publish('http://localhost:8787/v1/media/relay/a/b');
    expect(result).toMatchObject({ state: 'failed', errorCode: 'media_relay_not_public' });
    expect(sent.some((call) => call.url.endsWith('/content/init/'))).toBe(false);
  });
});
