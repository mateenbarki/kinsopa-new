/**
 * The OAuth connect flow: start builds a single-use state and the provider URL,
 * the callback exchanges the code, stores the account and its encrypted token,
 * and every outcome ends as a redirect back to the app.
 *
 * Provider calls are stubbed; everything else (routes, database, crypto) is real.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';

const run = randomUUID();

// Set before the app's env module is first imported, further down.
process.env.FACEBOOK_APP_ID = 'test-facebook-app-id';
process.env.FACEBOOK_APP_SECRET = 'test-facebook-app-secret';
process.env.INSTAGRAM_APP_ID = 'test-instagram-app-id';
process.env.INSTAGRAM_APP_SECRET = 'test-instagram-app-secret';
process.env.API_PUBLIC_URL = 'https://api.kinsopa.test';
process.env.WEB_ORIGIN = 'https://app.kinsopa.test';
process.env.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');

const clerkIds = { owner: `oauth_owner_${run}`, viewer: `oauth_viewer_${run}` };
const ids = { owner: '', viewer: '', workspace: '' };

let app: FastifyInstance;
let db: typeof import('../src/db/client.js').db;
let schema: typeof import('../src/db/schema.js');
let closeDatabase: typeof import('../src/db/client.js').closeDatabase;
let openSealed: typeof import('../src/lib/crypto.js').open;

type Method = 'GET' | 'POST' | 'DELETE';

function as(who: keyof typeof clerkIds | null, method: Method, url: string, payload?: object) {
  return app.inject({
    method,
    url,
    headers: who ? { 'x-test-user': clerkIds[who] } : {},
    ...(payload ? { payload } : {}),
  });
}

function jsonResponse(payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    headers: { 'content-type': 'application/json' },
  });
}

function providerUrl(input: string | URL | Request): string {
  return typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
}

/** The code exchange is a multipart form; keep its fields readable in assertions. */
function formFields(body: BodyInit | null | undefined): Record<string, string> | undefined {
  if (!body) return undefined;
  if (typeof FormData !== 'undefined' && body instanceof FormData) {
    return Object.fromEntries(body.entries() as Iterable<[string, string]>);
  }
  return Object.fromEntries(new URLSearchParams(String(body)).entries());
}

/**
 * Stubs Business Login for Instagram: the code exchange on api.instagram.com, the
 * long-lived exchange and the profile lookup on graph.instagram.com.
 */
function stubInstagramLogin(profile: Record<string, unknown>) {
  const calls: { url: string; body?: Record<string, string> }[] = [];
  const mock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const target = providerUrl(input);
    calls.push({ url: target, body: formFields(init?.body) });

    if (target.startsWith('https://api.instagram.com/oauth/access_token')) {
      return jsonResponse({
        data: [
          {
            access_token: 'short-lived-ig-token',
            user_id: 'ig-user-9',
            permissions: 'instagram_business_basic,instagram_business_content_publish',
          },
        ],
      });
    }
    if (target.startsWith('https://graph.instagram.com/access_token')) {
      return jsonResponse({
        access_token: 'long-lived-ig-token',
        token_type: 'bearer',
        expires_in: 5_184_000,
      });
    }
    if (target.startsWith('https://graph.instagram.com/v23.0/me')) {
      return jsonResponse(profile);
    }
    throw new Error(`unexpected provider call: ${target}`);
  });
  vi.stubGlobal('fetch', mock);
  return { mock, calls };
}

/** Stubs Meta's token and Pages endpoints and records what was asked for. */
function stubMeta(accounts: unknown[]) {
  const calls: string[] = [];
  const mock = vi.fn(async (input: string | URL | Request) => {
    const target =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    calls.push(target);

    if (target.includes('/oauth/access_token')) {
      if (target.includes('grant_type=fb_exchange_token')) {
        return jsonResponse({ access_token: 'long-lived-user-token', expires_in: 5_184_000 });
      }
      return jsonResponse({ access_token: 'short-lived-user-token', expires_in: 3_600 });
    }
    if (target.includes('/me/accounts')) {
      return jsonResponse({ data: accounts });
    }
    throw new Error(`unexpected provider call: ${target}`);
  });
  vi.stubGlobal('fetch', mock);
  return { mock, calls };
}

async function startConnect(who: keyof typeof clerkIds, platform: string) {
  const response = await as(who, 'POST', `/v1/workspaces/${ids.workspace}/connections/${platform}/start`, {
    redirectTo: '/app/connections',
  });
  return response;
}

beforeAll(async () => {
  const { buildApp } = await import('../src/app.js');
  const client = await import('../src/db/client.js');
  const users = await import('../src/services/users.js');
  const subscriptions = await import('../src/services/subscriptions.js');
  const crypto = await import('../src/lib/crypto.js');
  const seed = await import('../src/db/seed.js');
  schema = await import('../src/db/schema.js');

  db = client.db;
  closeDatabase = client.closeDatabase;
  openSealed = crypto.open;

  await seed.seedPlans();
  app = await buildApp({
    logger: false,
    resolveUserId: async (request) => (request.headers['x-test-user'] as string | undefined) ?? null,
  });

  for (const clerkId of Object.values(clerkIds)) {
    await users.upsertUserFromClerk({
      clerkId,
      email: `${clerkId}@example.test`,
      name: null,
      imageUrl: null,
    });
  }
  ids.owner = (await users.findUserByClerkId(clerkIds.owner))!.id;
  ids.viewer = (await users.findUserByClerkId(clerkIds.viewer))!.id;
  await subscriptions.setComplimentaryAccess(`${clerkIds.owner}@example.test`, true);

  ids.workspace = (await as('owner', 'POST', '/v1/workspaces', { name: 'OAuth test' })).json()
    .workspace.id;
  await db
    .insert(schema.memberships)
    .values({ workspaceId: ids.workspace, userId: ids.viewer, role: 'viewer' });
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await db.delete(schema.workspaces).where(inArray(schema.workspaces.id, [ids.workspace]));
  await db.delete(schema.users).where(inArray(schema.users.id, [ids.owner, ids.viewer]));
  await app.close();
  await closeDatabase();
});

describe('oauth connect', () => {
  it('builds a provider URL that returns to the registered callback', async () => {
    const response = await startConnect('owner', 'facebook');
    expect(response.statusCode).toBe(200);

    const url = new URL(response.json().authorizeUrl);
    expect(`${url.origin}${url.pathname}`).toBe('https://www.facebook.com/v23.0/dialog/oauth');
    expect(url.searchParams.get('client_id')).toBe('test-facebook-app-id');
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('redirect_uri')).toBe(
      'https://api.kinsopa.test/v1/oauth/facebook/callback',
    );
    expect(url.searchParams.get('scope')).toContain('pages_manage_posts');
    expect(url.searchParams.get('state')).toBeTruthy();
  });

  it('stores the Page and its encrypted token, then consumes the state', async () => {
    stubMeta([
      {
        id: 'page-1',
        name: 'Kinsopa Page',
        access_token: 'page-token-1',
        tasks: ['CREATE_CONTENT'],
        picture: { data: { url: 'https://img.test/page.png' } },
      },
      {
        id: 'page-2',
        name: 'No publish rights',
        access_token: 'page-token-2',
        tasks: ['MODERATE'],
      },
    ]);

    const started = await startConnect('owner', 'facebook');
    const state = new URL(started.json().authorizeUrl).searchParams.get('state')!;

    const callback = await app.inject({
      method: 'GET',
      url: `/v1/oauth/facebook/callback?code=auth-code&state=${state}`,
    });

    expect(callback.statusCode).toBe(302);
    expect(callback.headers.location).toBe(
      'https://app.kinsopa.test/app/connections?connected=facebook',
    );

    const accounts = await db
      .select()
      .from(schema.socialAccounts)
      .where(eq(schema.socialAccounts.workspaceId, ids.workspace));

    // Only the Page the user can publish to becomes an account.
    expect(accounts).toHaveLength(1);
    expect(accounts[0]!.displayName).toBe('Kinsopa Page');
    expect(accounts[0]!.status).toBe('connected');
    expect(accounts[0]!.tokenExpiresAt).toBeNull();

    const [credential] = await db
      .select()
      .from(schema.socialCredentials)
      .where(eq(schema.socialCredentials.socialAccountId, accounts[0]!.id));

    const bundle = JSON.parse(
      openSealed({
        ciphertext: credential!.ciphertext,
        iv: credential!.iv,
        authTag: credential!.authTag,
        keyVersion: credential!.keyVersion,
      }),
    );
    expect(bundle.accessToken).toBe('page-token-1');
    expect(bundle.extra.pageId).toBe('page-1');

    // The same state cannot be replayed.
    const replay = await app.inject({
      method: 'GET',
      url: `/v1/oauth/facebook/callback?code=auth-code&state=${state}`,
    });
    expect(replay.headers.location).toBe(
      'https://app.kinsopa.test/app/connections?connect=failed&platform=facebook&reason=expired',
    );
    const afterReplay = await db
      .select()
      .from(schema.socialAccounts)
      .where(eq(schema.socialAccounts.workspaceId, ids.workspace));
    expect(afterReplay).toHaveLength(1);
  });

  it('starts Instagram at Instagram Login, with no Facebook step', async () => {
    const response = await startConnect('owner', 'instagram');
    expect(response.statusCode).toBe(200);

    const url = new URL(response.json().authorizeUrl);
    expect(`${url.origin}${url.pathname}`).toBe('https://www.instagram.com/oauth/authorize');
    expect(url.searchParams.get('client_id')).toBe('test-instagram-app-id');
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('redirect_uri')).toBe(
      'https://api.kinsopa.test/v1/oauth/instagram/callback',
    );
    expect(url.searchParams.get('scope')).toBe(
      'instagram_business_basic,instagram_business_content_publish',
    );
    expect(url.searchParams.get('enable_fb_login')).toBe('false');
    expect(url.searchParams.get('state')).toBeTruthy();
  });

  it('connects a Creator account that has no Facebook Page', async () => {
    const provider = stubInstagramLogin({
      user_id: 'ig-user-9',
      username: 'kinsopa',
      account_type: 'MEDIA_CREATOR',
      profile_picture_url: 'https://img.test/ig.png',
    });

    const started = await startConnect('owner', 'instagram');
    const state = new URL(started.json().authorizeUrl).searchParams.get('state')!;

    const callback = await app.inject({
      method: 'GET',
      url: `/v1/oauth/instagram/callback?code=auth-code&state=${state}`,
    });
    expect(callback.headers.location).toBe(
      'https://app.kinsopa.test/app/connections?connected=instagram',
    );

    // Nothing on this path looks at Pages.
    expect(provider.calls.some((call) => call.url.includes('/me/accounts'))).toBe(false);
    expect(provider.calls[0]!.body?.grant_type).toBe('authorization_code');
    expect(provider.calls[0]!.body?.redirect_uri).toBe(
      'https://api.kinsopa.test/v1/oauth/instagram/callback',
    );
    expect(provider.calls.some((call) => call.url.includes('ig_exchange_token'))).toBe(true);

    const [account] = await db
      .select()
      .from(schema.socialAccounts)
      .where(
        and(
          eq(schema.socialAccounts.workspaceId, ids.workspace),
          eq(schema.socialAccounts.platform, 'instagram'),
        ),
      );

    expect(account!.externalId).toBe('ig-user-9');
    expect(account!.displayName).toBe('@kinsopa');
    expect(account!.avatarUrl).toBe('https://img.test/ig.png');
    expect(account!.status).toBe('connected');
    expect(account!.metadata).toMatchObject({
      igUserId: 'ig-user-9',
      loginType: 'instagram',
      accountType: 'MEDIA_CREATOR',
    });
    expect(account!.scopes).toEqual([
      'instagram_business_basic',
      'instagram_business_content_publish',
    ]);
    // A 60-day token: the expiry is stored so the UI can warn before it lapses.
    expect(account!.tokenExpiresAt).not.toBeNull();

    const [credential] = await db
      .select()
      .from(schema.socialCredentials)
      .where(eq(schema.socialCredentials.socialAccountId, account!.id));

    const bundle = JSON.parse(
      openSealed({
        ciphertext: credential!.ciphertext,
        iv: credential!.iv,
        authTag: credential!.authTag,
        keyVersion: credential!.keyVersion,
      }),
    );
    expect(bundle.accessToken).toBe('long-lived-ig-token');
    expect(bundle.extra.igUserId).toBe('ig-user-9');
    expect(Date.parse(bundle.expiresAt)).toBeGreaterThan(Date.now());
  });

  it('refuses a personal account instead of storing one that cannot publish', async () => {
    stubInstagramLogin({
      user_id: 'ig-personal',
      username: 'personal',
      account_type: 'PERSONAL',
    });

    const started = await startConnect('owner', 'instagram');
    const state = new URL(started.json().authorizeUrl).searchParams.get('state');

    const callback = await app.inject({
      method: 'GET',
      url: `/v1/oauth/instagram/callback?code=auth-code&state=${state}`,
    });
    expect(callback.headers.location).toBe(
      'https://app.kinsopa.test/app/connections?connect=failed&platform=instagram&reason=no_accounts',
    );

    const stored = await db
      .select()
      .from(schema.socialAccounts)
      .where(
        and(
          eq(schema.socialAccounts.workspaceId, ids.workspace),
          eq(schema.socialAccounts.externalId, 'ig-personal'),
        ),
      );
    expect(stored).toHaveLength(0);
  });

  it('refreshes an Instagram token for another 60 days', async () => {
    stubInstagramLogin({
      user_id: 'ig-user-11',
      username: 'refreshing',
      account_type: 'BUSINESS',
    });

    const started = await startConnect('owner', 'instagram');
    const state = new URL(started.json().authorizeUrl).searchParams.get('state')!;
    await app.inject({
      method: 'GET',
      url: `/v1/oauth/instagram/callback?code=auth-code&state=${state}`,
    });

    const [account] = await db
      .select()
      .from(schema.socialAccounts)
      .where(
        and(
          eq(schema.socialAccounts.workspaceId, ids.workspace),
          eq(schema.socialAccounts.externalId, 'ig-user-11'),
        ),
      );
    expect(account).toBeDefined();

    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        calls.push(providerUrl(input));
        return jsonResponse({
          access_token: 'refreshed-ig-token',
          token_type: 'bearer',
          expires_in: 5_184_000,
        });
      }),
    );

    const oauth = await import('../src/services/oauth.js');
    const expiresAt = await oauth.refreshInstagramToken(account!.id);

    expect(calls[0]).toContain('https://graph.instagram.com/refresh_access_token');
    expect(calls[0]).toContain('grant_type=ig_refresh_token');
    expect(expiresAt).not.toBeNull();
    expect(expiresAt!.getTime()).toBeGreaterThan(account!.tokenExpiresAt!.getTime());

    const [credential] = await db
      .select()
      .from(schema.socialCredentials)
      .where(eq(schema.socialCredentials.socialAccountId, account!.id));
    const bundle = JSON.parse(
      openSealed({
        ciphertext: credential!.ciphertext,
        iv: credential!.iv,
        authTag: credential!.authTag,
        keyVersion: credential!.keyVersion,
      }),
    );
    expect(bundle.accessToken).toBe('refreshed-ig-token');

    const [updated] = await db
      .select()
      .from(schema.socialAccounts)
      .where(eq(schema.socialAccounts.id, account!.id));
    expect(updated!.status).toBe('connected');
    expect(updated!.tokenExpiresAt!.getTime()).toBe(expiresAt!.getTime());
  });

  it('does not try to refresh a Facebook Page token', async () => {
    const [page] = await db
      .select()
      .from(schema.socialAccounts)
      .where(
        and(
          eq(schema.socialAccounts.workspaceId, ids.workspace),
          eq(schema.socialAccounts.platform, 'facebook'),
        ),
      );
    expect(page).toBeDefined();

    const oauth = await import('../src/services/oauth.js');
    expect(await oauth.refreshInstagramToken(page!.id)).toBeNull();
  });

  it('refuses a platform that cannot be connected yet', async () => {
    const response = await startConnect('owner', 'linkedin');
    expect(response.statusCode).toBe(400);
  });

  it('refuses a live platform whose app credentials are missing', async () => {
    const saved = process.env.FACEBOOK_APP_ID;
    delete process.env.FACEBOOK_APP_ID;
    try {
      const response = await startConnect('owner', 'facebook');
      expect(response.statusCode).toBe(503);
    } finally {
      process.env.FACEBOOK_APP_ID = saved;
    }
  });

  it('requires the connection:manage permission', async () => {
    const response = await startConnect('viewer', 'facebook');
    expect(response.statusCode).toBe(403);
  });
});
