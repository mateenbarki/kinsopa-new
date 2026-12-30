/**
 * The paywall and the Polar webhook, against a real Postgres. Only sign-in is
 * replaced; signatures are produced the way Polar documents them.
 */
import { createHmac, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';

const secret = vi.hoisted(() => {
  const value = `whsec_${Buffer.from('kinsopa-test-secret-0123456789ab').toString('base64')}`;
  process.env.POLAR_WEBHOOK_SECRET = value;
  process.env.POLAR_PRODUCT_CREATOR_MONTHLY = 'prod_creator_month';
  return value;
});

import { buildApp } from '../src/app.js';
import { closeDatabase, db } from '../src/db/client.js';
import { seedPlans } from '../src/db/seed.js';
import { posts, users } from '../src/db/schema.js';
import { findUserByClerkId, upsertUserFromClerk } from '../src/services/users.js';

const clerkId = `test_pay_${randomUUID()}`;
let app: FastifyInstance;
let userId = '';
let workspaceId = '';

const call = (method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object) =>
  app.inject({ method, url, headers: { 'x-test-user': clerkId }, ...(payload ? { payload } : {}) });

function deliver(type: string, status: string, modified: string, key = secret.slice(6)) {
  const body = JSON.stringify({
    type,
    data: {
      id: `sub_${userId}`,
      status,
      product_id: 'prod_creator_month',
      customer_id: 'cus_1',
      customer: { external_id: userId },
      created_at: '2026-01-01T00:00:00Z',
      modified_at: modified,
      current_period_end: '2027-02-01T00:00:00Z',
      cancel_at_period_end: false,
    },
  });
  const id = randomUUID();
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = createHmac('sha256', Buffer.from(key, 'base64'))
    .update(`${id}.${timestamp}.${body}`)
    .digest('base64');
  return app.inject({
    method: 'POST',
    url: '/v1/webhooks/polar',
    headers: {
      'content-type': 'application/json',
      'webhook-id': id,
      'webhook-timestamp': timestamp,
      'webhook-signature': `v1,${signature}`,
    },
    payload: body,
  });
}

beforeAll(async () => {
  await seedPlans();
  app = await buildApp({
    logger: false,
    resolveUserId: async (request) => (request.headers['x-test-user'] as string | undefined) ?? null,
  });
  await upsertUserFromClerk({ clerkId, email: `${clerkId}@example.test`, name: null, imageUrl: null });
  userId = (await findUserByClerkId(clerkId))!.id;
});

afterAll(async () => {
  await db.delete(users).where(eq(users.id, userId));
  await app.close();
  await closeDatabase();
});

describe('paid access', () => {
  it('blocks product use before payment', async () => {
    expect((await call('POST', '/v1/workspaces', { name: 'Paid' })).statusCode).toBe(402);
    expect((await call('GET', '/v1/me')).json().subscription.active).toBe(false);
  });

  it('ignores a webhook with a bad signature', async () => {
    const forged = Buffer.from('someone-else').toString('base64');
    expect((await deliver('subscription.active', 'active', '2026-02-01T00:00:00Z', forged)).statusCode).toBe(403);
    expect((await call('GET', '/v1/me')).json().subscription.active).toBe(false);
  });

  it('unlocks from a verified webhook', async () => {
    expect((await deliver('subscription.active', 'active', '2026-02-02T00:00:00Z')).statusCode).toBe(202);
    const created = await call('POST', '/v1/workspaces', { name: 'Paid' });
    expect(created.statusCode).toBe(201);
    workspaceId = created.json().workspace.id;
    expect((await call('POST', `/v1/workspaces/${workspaceId}/posts`, { body: 'kept' })).statusCode).toBe(201);
    expect((await call('POST', '/v1/workspaces', { name: 'Second' })).statusCode).toBe(403);
  });

  it('locks on lapse without deleting anything', async () => {
    await deliver('subscription.revoked', 'canceled', '2026-03-01T00:00:00Z');
    const base = `/v1/workspaces/${workspaceId}`;
    expect((await call('GET', `${base}/posts`)).statusCode).toBe(402);
    expect((await call('GET', `${base}/connections`)).statusCode).toBe(402);
    expect((await call('GET', base)).statusCode).toBe(200);
    expect((await call('PATCH', base, { name: 'Renamed' })).statusCode).toBe(200);
    expect(await db.select().from(posts).where(eq(posts.workspaceId, workspaceId))).toHaveLength(1);
  });

  it('does not let an older delivery restore access', async () => {
    await deliver('subscription.updated', 'active', '2026-02-15T00:00:00Z');
    expect((await call('GET', '/v1/me')).json().subscription.active).toBe(false);
  });
});
