/**
 * Workspace A must never read or change workspace B, through any endpoint.
 * Runs against a real Postgres (DATABASE_URL) with migrations applied. Sign-in
 * is replaced by an injected resolver; everything behind it is the real app.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { closeDatabase, db } from '../src/db/client.js';
import { seedPlans } from '../src/db/seed.js';
import { memberships, socialAccounts, users, workspaces } from '../src/db/schema.js';
import { findUserByClerkId, upsertUserFromClerk } from '../src/services/users.js';
import { setComplimentaryAccess } from '../src/services/subscriptions.js';

const run = randomUUID();
const clerkIds = { a: `test_a_${run}`, b: `test_b_${run}`, viewer: `test_v_${run}` };

let app: FastifyInstance;
const ids = { userA: '', userB: '', viewer: '', wsA: '', wsB: '', postB: '', accountB: '', groupB: '' };

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';

function as(who: keyof typeof clerkIds | null, method: Method, url: string, payload?: object) {
  return app.inject({
    method,
    url,
    headers: who ? { 'x-test-user': clerkIds[who] } : {},
    ...(payload ? { payload } : {}),
  });
}

async function createUser(clerkId: string): Promise<string> {
  await upsertUserFromClerk({ clerkId, email: `${clerkId}@example.test`, name: null, imageUrl: null });
  return (await findUserByClerkId(clerkId))!.id;
}

beforeAll(async () => {
  await seedPlans();
  app = await buildApp({
    logger: false,
    resolveUserId: async (request) => (request.headers['x-test-user'] as string | undefined) ?? null,
  });

  ids.userA = await createUser(clerkIds.a);
  ids.userB = await createUser(clerkIds.b);
  ids.viewer = await createUser(clerkIds.viewer);
  for (const clerkId of [clerkIds.a, clerkIds.b]) {
    await setComplimentaryAccess(`${clerkId}@example.test`, true);
  }

  ids.wsA = (await as('a', 'POST', '/v1/workspaces', { name: 'Alpha' })).json().workspace.id;
  ids.wsB = (await as('b', 'POST', '/v1/workspaces', { name: 'Bravo' })).json().workspace.id;
  await db.insert(memberships).values({ workspaceId: ids.wsA, userId: ids.viewer, role: 'viewer' });

  // The account row is inserted directly as a fixture; the connect flow has its own test.
  const [account] = await db
    .insert(socialAccounts)
    .values({ workspaceId: ids.wsB, platform: 'facebook', externalId: run, displayName: 'B page' })
    .returning();
  ids.accountB = account!.id;

  ids.postB = (
    await as('b', 'POST', `/v1/workspaces/${ids.wsB}/posts`, { body: 'secret of B' })
  ).json().post.id;
  ids.groupB = (
    await as('b', 'POST', `/v1/workspaces/${ids.wsB}/account-groups`, {
      name: 'Bravo group',
      accountIds: [ids.accountB],
    })
  ).json().group.id;
});

afterAll(async () => {
  await db.delete(workspaces).where(inArray(workspaces.id, [ids.wsA, ids.wsB]));
  await db.delete(users).where(inArray(users.id, [ids.userA, ids.userB, ids.viewer]));
  await app.close();
  await closeDatabase();
});

describe('tenant isolation', () => {
  it('hides every workspace B endpoint from a non-member', async () => {
    const base = `/v1/workspaces/${ids.wsB}`;
    const attempts: [Method, string, object?][] = [
      ['GET', base],
      ['PATCH', base, { name: 'Taken' }],
      ['DELETE', base],
      ['GET', `${base}/usage`],
      ['POST', `${base}/leave`],
      ['GET', `${base}/members`],
      ['PATCH', `${base}/members/${ids.userB}`, { role: 'viewer' }],
      ['DELETE', `${base}/members/${ids.userB}`],
      ['GET', `${base}/invitations`],
      ['POST', `${base}/invitations`, { email: 'x@example.test', role: 'admin' }],
      ['DELETE', `${base}/invitations/${randomUUID()}`],
      ['GET', `${base}/posts`],
      ['POST', `${base}/posts`, { body: 'intruder' }],
      ['GET', `${base}/posts/${ids.postB}`],
      ['PATCH', `${base}/posts/${ids.postB}`, { body: 'changed' }],
      ['DELETE', `${base}/posts/${ids.postB}`],
      ['POST', `${base}/posts/${ids.postB}/duplicate`],
      ['GET', `${base}/connections`],
      ['DELETE', `${base}/connections/${ids.accountB}`],
      ['GET', `${base}/account-groups`],
      ['POST', `${base}/account-groups`, { name: 'Intruder' }],
      ['DELETE', `${base}/account-groups/${ids.groupB}`],
    ];
    for (const [method, url, payload] of attempts) {
      const response = await as('a', method, url, payload);
      expect(response.statusCode, `${method} ${url}`).toBe(404);
    }
  });

  it("cannot reach B's records through A's own workspace", async () => {
    const base = `/v1/workspaces/${ids.wsA}`;
    const attempts: [Method, string, object?][] = [
      ['GET', `${base}/posts/${ids.postB}`],
      ['PATCH', `${base}/posts/${ids.postB}`, { body: 'changed' }],
      ['DELETE', `${base}/posts/${ids.postB}`],
      ['POST', `${base}/posts/${ids.postB}/duplicate`],
      ['DELETE', `${base}/connections/${ids.accountB}`],
      ['DELETE', `${base}/account-groups/${ids.groupB}`],
      ['POST', `${base}/account-groups`, { name: 'Stolen', accountIds: [ids.accountB] }],
      ['PATCH', `${base}/members/${ids.userB}`, { role: 'viewer' }],
      ['DELETE', `${base}/members/${ids.userB}`],
    ];
    for (const [method, url, payload] of attempts) {
      const response = await as('a', method, url, payload);
      expect(response.statusCode, `${method} ${url}`).toBe(404);
    }

    const withForeignAccount = await as('a', 'POST', `${base}/posts`, {
      body: 'x',
      socialAccountIds: [ids.accountB],
    });
    expect(withForeignAccount.statusCode).toBe(400);
    expect((await as('a', 'GET', `${base}/posts`)).body).not.toContain('secret of B');
  });

  it('leaves workspace B untouched', async () => {
    const post = await as('b', 'GET', `/v1/workspaces/${ids.wsB}/posts/${ids.postB}`);
    expect(post.json().post.body).toBe('secret of B');
    const connections = (await as('b', 'GET', `/v1/workspaces/${ids.wsB}/connections`)).json();
    expect(connections.accounts).toHaveLength(1);
    expect(connections.groups).toHaveLength(1);
  });

  it('keeps viewers read-only', async () => {
    const base = `/v1/workspaces/${ids.wsA}`;
    expect((await as('viewer', 'GET', `${base}/posts`)).statusCode).toBe(200);
    expect((await as('viewer', 'POST', `${base}/posts`, { body: 'no' })).statusCode).toBe(403);
    expect((await as('viewer', 'PATCH', base, { name: 'No' })).statusCode).toBe(403);
  });

  it('requires sign-in', async () => {
    expect((await as(null, 'GET', '/v1/me')).statusCode).toBe(401);
    expect((await as(null, 'GET', `/v1/workspaces/${ids.wsA}`)).statusCode).toBe(401);
  });

  it('answers 404, not a server error, for malformed ids', async () => {
    expect((await as('a', 'GET', '/v1/workspaces/not-an-id')).statusCode).toBe(404);
    const url = `/v1/workspaces/${ids.wsA}/posts/not-an-id`;
    expect((await as('a', 'GET', url)).statusCode).toBe(404);
  });
});
