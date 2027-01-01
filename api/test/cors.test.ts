/**
 * Cross-origin browser uploads.
 *
 * The web app and the API are separate origins in production, so the browser's
 * `PUT /v1/media/part` is preflighted first. These tests check the preflight
 * answer, the origin allowlist, and a full multipart upload sent with a browser
 * Origin header through the in-memory media store.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';

const ORIGIN = 'https://app.kinsopa.com';
const OTHER_ORIGIN = 'https://www.kinsopa.com';

// Set before the app's env module is first imported, further down.
process.env.WEB_ORIGIN = `${ORIGIN},${OTHER_ORIGIN},*`;
process.env.MEDIA_URL_SECRET = 'test-media-url-secret-test-media-url-secret';
process.env.MEDIA_TMP_DIR = '/tmp';
process.env.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString('base64');

const { buildApp } = await import('../src/app.js');
const { closeDatabase, db } = await import('../src/db/client.js');
const { seedPlans } = await import('../src/db/seed.js');
const { users, workspaces } = await import('../src/db/schema.js');
const { upsertUserFromClerk } = await import('../src/services/users.js');
const { setComplimentaryAccess } = await import('../src/services/subscriptions.js');
const { setMediaStore } = await import('../src/media/storage.js');
const { memoryMediaStore } = await import('./helpers/memory-media-store.js');

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

const clerkId = `cors_${randomUUID()}`;
let app: FastifyInstance;
let workspaceId = '';
const store = memoryMediaStore();

const inject = (input: {
  method: 'GET' | 'POST' | 'PUT' | 'OPTIONS';
  url: string;
  origin?: string;
  user?: string;
  headers?: Record<string, string>;
  payload?: object | Buffer;
}) =>
  app.inject({
    method: input.method,
    url: input.url,
    headers: {
      ...(input.origin ? { origin: input.origin } : {}),
      ...(input.user ? { 'x-test-user': input.user } : {}),
      ...(Buffer.isBuffer(input.payload) ? { 'content-type': 'application/octet-stream' } : {}),
      ...input.headers,
    },
    ...(input.payload ? { payload: input.payload } : {}),
  });

beforeAll(async () => {
  await seedPlans();
  app = await buildApp({
    logger: false,
    resolveUserId: async (request) => (request.headers['x-test-user'] as string | undefined) ?? null,
  });
  setMediaStore(store);
  await upsertUserFromClerk({ clerkId, email: `${clerkId}@example.test`, name: null, imageUrl: null });
  await setComplimentaryAccess(`${clerkId}@example.test`, true);
  workspaceId = (
    await inject({
      method: 'POST',
      url: '/v1/workspaces',
      user: clerkId,
      payload: { name: 'CORS' },
    })
  ).json().workspace.id;
});

beforeEach(() => {
  store.objects.clear();
  store.uploads.clear();
  store.parts.length = 0;
});

afterAll(async () => {
  await db.delete(workspaces).where(inArray(workspaces.id, [workspaceId]));
  await db.delete(users).where(eq(users.clerkId, clerkId));
  await app.close();
  await closeDatabase();
});

describe('CORS preflight', () => {
  it('allows PUT with the upload headers from an allowed origin', async () => {
    const response = await inject({
      method: 'OPTIONS',
      url: '/v1/media/part',
      origin: ORIGIN,
      headers: {
        'access-control-request-method': 'PUT',
        'access-control-request-headers': 'content-type, authorization',
      },
    });

    expect(response.statusCode).toBe(204);
    expect(response.headers['access-control-allow-origin']).toBe(ORIGIN);
    expect(response.headers['access-control-allow-credentials']).toBe('true');
    expect(String(response.headers['access-control-allow-methods'])).toContain('PUT');
    const allowedHeaders = String(response.headers['access-control-allow-headers']).toLowerCase();
    expect(allowedHeaders).toContain('content-type');
    expect(allowedHeaders).toContain('authorization');
  });

  it('answers no preflight for an origin outside WEB_ORIGIN', async () => {
    const response = await inject({
      method: 'OPTIONS',
      url: '/v1/media/part',
      origin: 'https://evil.example',
      headers: {
        'access-control-request-method': 'PUT',
        'access-control-request-headers': 'content-type',
      },
    });

    expect(response.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('never reflects a wildcard origin, even if one is configured', async () => {
    const response = await inject({
      method: 'OPTIONS',
      url: '/v1/media/part',
      origin: 'https://other.example',
      headers: { 'access-control-request-method': 'PUT' },
    });
    expect(response.headers['access-control-allow-origin']).toBeUndefined();

    const allowed = await inject({
      method: 'GET',
      url: '/healthz',
      origin: ORIGIN,
    });
    expect(allowed.headers['access-control-allow-origin']).toBe(ORIGIN);
    expect(allowed.headers['access-control-allow-origin']).not.toBe('*');
  });
});

describe('browser-origin multipart upload', () => {
  it('accepts every request with the browser Origin and exposes the result', async () => {
    const sessionResponse = await inject({
      method: 'POST',
      url: `/v1/workspaces/${workspaceId}/media`,
      origin: ORIGIN,
      user: clerkId,
      payload: { fileName: 'photo.png', mimeType: 'image/png', sizeBytes: PNG.length, kind: 'image' },
    });
    expect(sessionResponse.statusCode).toBe(201);
    expect(sessionResponse.headers['access-control-allow-origin']).toBe(ORIGIN);
    const session = sessionResponse.json();

    const url = new URL(session.parts[0].url);
    const part = await inject({
      method: 'PUT',
      url: url.pathname.replace(/^\/api/, '') + url.search,
      origin: ORIGIN,
      payload: PNG,
    });
    expect(part.statusCode).toBe(200);
    expect(part.headers['access-control-allow-origin']).toBe(ORIGIN);
    expect(store.parts).toHaveLength(1);

    const complete = await inject({
      method: 'POST',
      url: `/v1/workspaces/${workspaceId}/media/${session.assetId}/complete`,
      origin: ORIGIN,
      user: clerkId,
    });
    expect(complete.statusCode).toBe(200);
    expect(complete.headers['access-control-allow-origin']).toBe(ORIGIN);
    expect(complete.json().asset).toMatchObject({ id: session.assetId, status: 'ready' });
  });

  it('leaves no CORS grant on a response to a disallowed origin', async () => {
    const response = await inject({
      method: 'PUT',
      url: '/v1/media/part?assetId=00000000-0000-0000-0000-000000000000&part=1&exp=1&sig=x',
      origin: 'https://evil.example',
      payload: PNG,
    });
    expect(response.headers['access-control-allow-origin']).toBeUndefined();
  });
});
