/**
 * The OAuth connect flow: start builds a single-use state and the provider URL,
 * the callback exchanges the code, stores the account and its encrypted token,
 * and every outcome ends as a redirect back to the app.
 *
 * Provider calls are stubbed; everything else (routes, database, crypto) is real.
 */
import { createHash, randomUUID } from 'node:crypto';
import { PLATFORM_CAPABILITIES } from '@kinsopa/shared';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';

const run = randomUUID();

// Set before the app's env module is first imported, further down.
process.env.FACEBOOK_APP_ID = 'test-facebook-app-id';
process.env.FACEBOOK_APP_SECRET = 'test-facebook-app-secret';
process.env.FACEBOOK_LOGIN_CONFIG_ID = 'test-facebook-config-id';
process.env.INSTAGRAM_APP_ID = 'test-instagram-app-id';
process.env.INSTAGRAM_APP_SECRET = 'test-instagram-app-secret';
process.env.INSTAGRAM_LOGIN_CONFIG_ID = 'test-login-config-id';
process.env.TIKTOK_CLIENT_KEY = 'test-tiktok-client-key';
process.env.TIKTOK_CLIENT_SECRET = 'test-tiktok-client-secret';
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
 * Stubs the Instagram API with Unified Login: the code exchange on
 * graph.facebook.com plus the business portfolio and shared account lookups.
 */
function stubUnifiedLogin(input: { accounts: unknown[]; clientBusinessId?: string }) {
  const calls: { url: string; body?: Record<string, string> }[] = [];
  const mock = vi.fn(async (request: string | URL | Request, init?: RequestInit) => {
    const target = providerUrl(request);
    calls.push({ url: target, body: formFields(init?.body) });

    if (target.startsWith('https://graph.facebook.com/v27.0/oauth/access_token')) {
      return jsonResponse({ access_token: 'suat-token', token_type: 'bearer' });
    }
    if (target.includes('/me/assigned_instagram_accounts')) {
      return jsonResponse({ data: input.accounts });
    }
    if (target.includes('/me?fields=client_business_id')) {
      return jsonResponse({
        client_business_id: input.clientBusinessId ?? 'client-business-1',
        id: 'app-scoped-id',
      });
    }
    throw new Error(`unexpected provider call: ${target}`);
  });
  vi.stubGlobal('fetch', mock);
  return { mock, calls };
}

/**
 * Stubs the Facebook Pages configuration: the Facebook Login for Business code
 * exchange, the client business id and the Pages assigned to the system user.
 */
function stubFacebookPages(input: { pages: unknown[]; clientBusinessId?: string }) {
  const calls: { url: string; body?: Record<string, string> }[] = [];
  const mock = vi.fn(async (request: string | URL | Request, init?: RequestInit) => {
    const target = providerUrl(request);
    calls.push({ url: target, body: formFields(init?.body) });

    if (target.startsWith('https://graph.facebook.com/v27.0/oauth/access_token')) {
      return jsonResponse({ access_token: 'facebook-suat-token', token_type: 'bearer' });
    }
    if (target.includes('/me/assigned_pages')) {
      return jsonResponse({ data: input.pages });
    }
    if (target.includes('/me?fields=client_business_id')) {
      return jsonResponse({ client_business_id: input.clientBusinessId ?? 'client-business-2' });
    }
    throw new Error(`unexpected provider call: ${target}`);
  });
  vi.stubGlobal('fetch', mock);
  return { mock, calls };
}

/**
 * Stubs TikTok Login Kit: the form-encoded code exchange and the profile the
 * token belongs to. TikTok answers 200 with an `error.code` of `ok` on success.
 */
function stubTikTok(input: {
  accessToken?: string;
  refreshToken?: string;
  openId?: string;
  displayName?: string;
}) {
  const calls: { url: string; body?: Record<string, string> }[] = [];
  const openId = input.openId ?? 'open-id-1';

  const mock = vi.fn(async (request: string | URL | Request, init?: RequestInit) => {
    const target = providerUrl(request);
    calls.push({ url: target, body: formFields(init?.body) });

    if (target.startsWith('https://open.tiktokapis.com/v2/oauth/token/')) {
      return jsonResponse({
        access_token: input.accessToken ?? 'tiktok-access-token',
        expires_in: 86400,
        refresh_token: input.refreshToken ?? 'tiktok-refresh-token',
        refresh_expires_in: 31536000,
        open_id: openId,
        scope: 'user.info.basic,video.publish,video.upload',
        token_type: 'Bearer',
      });
    }
    if (target.startsWith('https://open.tiktokapis.com/v2/user/info/')) {
      return jsonResponse({
        data: {
          user: {
            open_id: openId,
            union_id: 'union-1',
            display_name: input.displayName ?? 'Kinsopa Clips',
            avatar_url: 'https://img.test/tiktok.png',
          },
        },
        error: { code: 'ok', message: '' },
      });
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
    // Facebook asks for its Pages through its own System-user configuration,
    // which carries the permissions, so there is no scope parameter.
    expect(url.searchParams.get('config_id')).toBe('test-facebook-config-id');
    expect(url.searchParams.get('scope')).toBeNull();
    expect(url.searchParams.get('prompt')).toBe('login');
    expect(url.searchParams.get('state')).toBeTruthy();
  });

  it('never asks Facebook for the withdrawn publish_actions permission', async () => {
    const response = await startConnect('owner', 'facebook');
    expect(response.json().authorizeUrl).not.toContain('publish_actions');
    // The permissions the login configuration must carry, also sent when a token is re-issued.
    expect(PLATFORM_CAPABILITIES.facebook.scopes).toEqual([
      'pages_show_list',
      'pages_read_engagement',
      'pages_manage_posts',
    ]);
  });

  it('connects nothing when a person shares no Page, and says a Page is needed', async () => {
    stubFacebookPages({ pages: [] });
    const started = await startConnect('owner', 'facebook');
    const state = new URL(started.json().authorizeUrl).searchParams.get('state')!;
    const callback = await app.inject({
      method: 'GET',
      url: `/v1/oauth/facebook/callback?code=auth-code&state=${state}`,
    });
    expect(callback.headers.location).toBe(
      'https://app.kinsopa.test/app/connections?connect=failed&platform=facebook&reason=no_accounts',
    );
    expect(PLATFORM_CAPABILITIES.facebook.accountRequirement).toContain(
      'Personal profiles are not supported',
    );
  });

  it('refuses Facebook when its login configuration is missing', async () => {
    const saved = process.env.FACEBOOK_LOGIN_CONFIG_ID;
    delete process.env.FACEBOOK_LOGIN_CONFIG_ID;
    try {
      expect((await startConnect('owner', 'facebook')).statusCode).toBe(503);
    } finally {
      process.env.FACEBOOK_LOGIN_CONFIG_ID = saved;
    }
  });

  it('stores each assigned Page with the system-user token, then consumes the state', async () => {
    const provider = stubFacebookPages({
      pages: [
        {
          id: 'page-1',
          name: 'Kinsopa Page',
          tasks: ['CREATE_CONTENT'],
          picture: { data: { url: 'https://img.test/page.png' } },
        },
        { id: 'page-2', name: 'No publish rights', tasks: ['MODERATE'] },
      ],
    });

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

    // Only the Page the client can publish to becomes an account.
    expect(accounts).toHaveLength(1);
    expect(accounts[0]!.displayName).toBe('Kinsopa Page');
    expect(accounts[0]!.status).toBe('connected');
    // The configuration issues a non-expiring token unless it is told otherwise.
    expect(accounts[0]!.tokenExpiresAt).toBeNull();

    // Pages come from the business-scoped edge, and no Page access token is asked
    // for here: the adapter reads it from the Page when it publishes.
    expect(provider.calls.some((call) => call.url.includes('/me/accounts'))).toBe(false);
    const pagesCall = provider.calls.find((call) => call.url.includes('/me/assigned_pages'));
    expect(pagesCall).toBeDefined();
    expect(new URL(pagesCall!.url).searchParams.get('fields')).toBe(
      'id,name,tasks,picture{url}',
    );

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
    expect(bundle.accessToken).toBe('facebook-suat-token');
    expect(bundle.extra).toMatchObject({
      pageId: 'page-1',
      loginType: 'facebook-unified',
      configId: 'test-facebook-config-id',
      clientBusinessId: 'client-business-2',
    });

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

  it('starts Instagram at the Unified Login dialog with our configuration', async () => {
    const response = await startConnect('owner', 'instagram');
    expect(response.statusCode).toBe(200);

    const url = new URL(response.json().authorizeUrl);
    // Unified Login is a Facebook Login for Business dialog that also offers the
    // Instagram option: the user is never asked for a Facebook Page.
    expect(`${url.origin}${url.pathname}`).toBe('https://www.facebook.com/v23.0/dialog/oauth');
    expect(url.searchParams.get('client_id')).toBe('test-instagram-app-id');
    expect(url.searchParams.get('config_id')).toBe('test-login-config-id');
    // prompt=login keeps the Instagram option on screen for a signed-in Facebook user.
    expect(url.searchParams.get('prompt')).toBe('login');
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('redirect_uri')).toBe(
      'https://api.kinsopa.test/v1/oauth/instagram/callback',
    );
    // Permissions come from the configuration, not from a scope parameter.
    expect(url.searchParams.get('scope')).toBeNull();
    expect(url.searchParams.get('state')).toBeTruthy();
  });

  it('connects an Instagram account shared from the business portfolio', async () => {
    const provider = stubUnifiedLogin({
      accounts: [{ id: 'ig-user-9', username: 'kinsopa' }],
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

    // The exchange uses the Meta app credentials and the exact callback the
    // authorize request sent, and nothing on this path ever looks at a Facebook Page.
    const exchange = provider.calls[0]!;
    expect(exchange.url).toContain('https://graph.facebook.com/v27.0/oauth/access_token');
    expect(exchange.url).toContain('client_id=test-instagram-app-id');
    expect(new URL(exchange.url).searchParams.get('redirect_uri')).toBe(
      'https://api.kinsopa.test/v1/oauth/instagram/callback',
    );
    expect(provider.calls.some((call) => call.url.includes('/me/accounts'))).toBe(false);
    expect(provider.calls.some((call) => call.url.includes('/assigned_instagram_accounts'))).toBe(
      true,
    );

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
    expect(account!.status).toBe('connected');
    expect(account!.metadata).toMatchObject({
      igUserId: 'ig-user-9',
      loginType: 'instagram-unified',
      configId: 'test-login-config-id',
      clientBusinessId: 'client-business-1',
    });
    expect(account!.scopes).toEqual(['instagram_basic', 'instagram_content_publish']);
    // The configuration issues a non-expiring token unless it is told otherwise.
    expect(account!.tokenExpiresAt).toBeNull();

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
    expect(bundle.accessToken).toBe('suat-token');
    expect(bundle.extra.clientBusinessId).toBe('client-business-1');
    expect(bundle.expiresAt).toBeNull();
  });

  it('names the provider error when Meta rejects the Instagram exchange', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              error: {
                message: 'Error validating client secret.',
                type: 'OAuthException',
                code: 101,
                error_subcode: 460,
                fbtrace_id: 'trace-abc',
              },
            }),
            { status: 400, headers: { 'content-type': 'application/json' } },
          ),
      ),
    );
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});

    try {
      const started = await startConnect('owner', 'instagram');
      const state = new URL(started.json().authorizeUrl).searchParams.get('state');

      const callback = await app.inject({
        method: 'GET',
        url: `/v1/oauth/instagram/callback?code=auth-code&state=${state}`,
      });
      expect(callback.headers.location).toBe(
        'https://app.kinsopa.test/app/connections?connect=failed&platform=instagram&reason=provider_error',
      );

      const [, detail] = logged.mock.calls.at(-1) as [string, Record<string, unknown>];
      expect(detail).toMatchObject({
        platform: 'instagram',
        name: 'ProviderError',
        step: 'token exchange',
        status: 400,
        provider: { code: 101, subcode: 460, type: 'OAuthException' },
      });
      // Neither the authorization code nor the app secret may reach the log.
      const loggedText = JSON.stringify(logged.mock.calls);
      expect(loggedText).not.toContain('auth-code');
      expect(loggedText).not.toContain('test-instagram-app-secret');
    } finally {
      logged.mockRestore();
    }
  });

  it('reports a login that shared no Instagram account', async () => {
    stubUnifiedLogin({ accounts: [] });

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
          eq(schema.socialAccounts.platform, 'instagram'),
          eq(schema.socialAccounts.externalId, 'ig-user-9'),
        ),
      );
    expect(stored).toHaveLength(1);
  });

  it('refuses Instagram when the login configuration is missing', async () => {
    const saved = process.env.INSTAGRAM_LOGIN_CONFIG_ID;
    delete process.env.INSTAGRAM_LOGIN_CONFIG_ID;
    try {
      expect((await startConnect('owner', 'instagram')).statusCode).toBe(503);
    } finally {
      process.env.INSTAGRAM_LOGIN_CONFIG_ID = saved;
    }
  });

  it('starts TikTok at its own Login Kit authorize URL with a PKCE challenge', async () => {
    const response = await startConnect('owner', 'tiktok');
    expect(response.statusCode).toBe(200);

    const url = new URL(response.json().authorizeUrl);
    // TikTok has its own authorize host and its own names for the app credentials.
    expect(`${url.origin}${url.pathname}`).toBe('https://www.tiktok.com/v2/auth/authorize/');
    expect(url.searchParams.get('client_key')).toBe('test-tiktok-client-key');
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('redirect_uri')).toBe(
      'https://api.kinsopa.test/v1/oauth/tiktok/callback',
    );
    // Login Kit asks for a comma-separated scope list, never a Meta config_id.
    expect(url.searchParams.get('scope')).toBe('user.info.basic,video.publish,video.upload');
    expect(url.searchParams.get('config_id')).toBeNull();
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');

    const state = url.searchParams.get('state')!;
    expect(state).toBeTruthy();

    // The verifier stays on the state row: only its S256 hash travels to TikTok.
    const [row] = await db
      .select()
      .from(schema.oauthStates)
      .where(eq(schema.oauthStates.state, state));
    expect(row!.platform).toBe('tiktok');
    expect(row!.codeVerifier).toBeTruthy();
    expect(url.searchParams.get('code_challenge')).toBe(
      createHash('sha256').update(row!.codeVerifier!).digest('base64url'),
    );
  });

  it('connects a TikTok account with the token pair TikTok issued', async () => {
    const provider = stubTikTok({});

    const started = await startConnect('owner', 'tiktok');
    const state = new URL(started.json().authorizeUrl).searchParams.get('state')!;
    const [stateRow] = await db
      .select()
      .from(schema.oauthStates)
      .where(eq(schema.oauthStates.state, state));

    const callback = await app.inject({
      method: 'GET',
      url: `/v1/oauth/tiktok/callback?code=tiktok-code&state=${state}`,
    });

    expect(callback.statusCode).toBe(302);
    expect(callback.headers.location).toBe(
      'https://app.kinsopa.test/app/connections?connected=tiktok',
    );

    // The exchange is form-encoded at TikTok's own endpoint and carries the
    // verifier the authorize request hashed.
    const exchange = provider.calls.find((call) =>
      call.url.startsWith('https://open.tiktokapis.com/v2/oauth/token/'),
    );
    expect(exchange).toBeDefined();
    expect(exchange!.body).toMatchObject({
      client_key: 'test-tiktok-client-key',
      client_secret: 'test-tiktok-client-secret',
      code: 'tiktok-code',
      grant_type: 'authorization_code',
      redirect_uri: 'https://api.kinsopa.test/v1/oauth/tiktok/callback',
      code_verifier: stateRow!.codeVerifier,
    });

    const [account] = await db
      .select()
      .from(schema.socialAccounts)
      .where(
        and(
          eq(schema.socialAccounts.workspaceId, ids.workspace),
          eq(schema.socialAccounts.platform, 'tiktok'),
        ),
      );

    expect(account!.externalId).toBe('open-id-1');
    expect(account!.displayName).toBe('Kinsopa Clips');
    expect(account!.avatarUrl).toBe('https://img.test/tiktok.png');
    expect(account!.status).toBe('connected');
    expect(account!.scopes).toEqual(['user.info.basic', 'video.publish', 'video.upload']);
    // A TikTok access token lives 24 hours, so an expiry is always recorded.
    expect(account!.tokenExpiresAt).not.toBeNull();
    expect(account!.metadata).toMatchObject({
      openId: 'open-id-1',
      loginType: 'tiktok-login-kit',
      unionId: 'union-1',
    });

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
    expect(bundle.accessToken).toBe('tiktok-access-token');
    // TikTok rotates the refresh token, so it is stored from the first exchange.
    expect(bundle.refreshToken).toBe('tiktok-refresh-token');
    expect(bundle.expiresAt).toBeTruthy();
    expect(bundle.refreshExpiresAt).toBeTruthy();

    // Single use: the same state cannot be replayed.
    const replay = await app.inject({
      method: 'GET',
      url: `/v1/oauth/tiktok/callback?code=tiktok-code&state=${state}`,
    });
    expect(replay.headers.location).toBe(
      'https://app.kinsopa.test/app/connections?connect=failed&platform=tiktok&reason=expired',
    );
  });

  it('refuses TikTok when its app credentials are missing', async () => {
    const saved = process.env.TIKTOK_CLIENT_SECRET;
    delete process.env.TIKTOK_CLIENT_SECRET;
    try {
      expect((await startConnect('owner', 'tiktok')).statusCode).toBe(503);
    } finally {
      process.env.TIKTOK_CLIENT_SECRET = saved;
    }
  });

  it('names the provider error when TikTok rejects the exchange', async () => {
    // TikTok reports failures in a 200 body: only `error.code` says it failed.
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              error: {
                code: 'invalid_grant',
                message: 'Authorization code is invalid or expired.',
                log_id: 'log-abc',
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
      ),
    );
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});

    try {
      const started = await startConnect('owner', 'tiktok');
      const state = new URL(started.json().authorizeUrl).searchParams.get('state');

      const callback = await app.inject({
        method: 'GET',
        url: `/v1/oauth/tiktok/callback?code=tiktok-code&state=${state}`,
      });
      expect(callback.headers.location).toBe(
        'https://app.kinsopa.test/app/connections?connect=failed&platform=tiktok&reason=provider_error',
      );

      const [, detail] = logged.mock.calls.at(-1) as [string, Record<string, unknown>];
      expect(detail).toMatchObject({
        platform: 'tiktok',
        name: 'ProviderError',
        step: 'token exchange',
        provider: { code: 'invalid_grant', logId: 'log-abc' },
      });
      // Neither the authorization code, the verifier nor the app secret is logged.
      const loggedText = JSON.stringify(logged.mock.calls);
      expect(loggedText).not.toContain('tiktok-code');
      expect(loggedText).not.toContain('test-tiktok-client-secret');
    } finally {
      logged.mockRestore();
    }
  });

  it('re-issues a TikTok token and keeps the rotated refresh token', async () => {
    stubTikTok({ openId: 'open-id-2', displayName: 'Refreshing' });
    const started = await startConnect('owner', 'tiktok');
    const state = new URL(started.json().authorizeUrl).searchParams.get('state')!;
    await app.inject({
      method: 'GET',
      url: `/v1/oauth/tiktok/callback?code=tiktok-code&state=${state}`,
    });

    const [account] = await db
      .select()
      .from(schema.socialAccounts)
      .where(
        and(
          eq(schema.socialAccounts.workspaceId, ids.workspace),
          eq(schema.socialAccounts.externalId, 'open-id-2'),
        ),
      );
    expect(account).toBeDefined();

    const calls: { url: string; body?: Record<string, string> }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (request: string | URL | Request, init?: RequestInit) => {
        calls.push({ url: providerUrl(request), body: formFields(init?.body) });
        return jsonResponse({
          access_token: 'tiktok-access-token-2',
          expires_in: 86400,
          refresh_token: 'tiktok-refresh-token-2',
          refresh_expires_in: 31536000,
          open_id: 'open-id-2',
          scope: 'user.info.basic,video.publish',
          token_type: 'Bearer',
        });
      }),
    );

    const oauth = await import('../src/services/oauth.js');
    const result = await oauth.refreshTikTokToken(account!.id);

    expect(calls[0]!.url).toBe('https://open.tiktokapis.com/v2/oauth/token/');
    expect(calls[0]!.body).toMatchObject({
      client_key: 'test-tiktok-client-key',
      client_secret: 'test-tiktok-client-secret',
      grant_type: 'refresh_token',
      refresh_token: 'tiktok-refresh-token',
    });
    expect(result?.expiresAt).toBeInstanceOf(Date);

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
    expect(bundle.accessToken).toBe('tiktok-access-token-2');
    // The old refresh token is spent once used: storing the new one is the point.
    expect(bundle.refreshToken).toBe('tiktok-refresh-token-2');
  });

  it('re-issues an Instagram token through the business portfolio', async () => {
    stubUnifiedLogin({ accounts: [{ id: 'ig-user-11', username: 'refreshing' }] });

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
      vi.fn(async (request: string | URL | Request) => {
        calls.push(providerUrl(request));
        return jsonResponse({ access_token: 'refreshed-suat-token' });
      }),
    );

    const oauth = await import('../src/services/oauth.js');
    const result = await oauth.refreshInstagramToken(account!.id);

    expect(calls[0]).toBe(
      'https://graph.facebook.com/v27.0/client-business-1/system_user_access_tokens',
    );
    expect(result).toEqual({ expiresAt: null });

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
    expect(bundle.accessToken).toBe('refreshed-suat-token');

    const [updated] = await db
      .select()
      .from(schema.socialAccounts)
      .where(eq(schema.socialAccounts.id, account!.id));
    expect(updated!.status).toBe('connected');
    expect(updated!.tokenExpiresAt).toBeNull();
  });

  it('re-issues a Facebook token through the client business portfolio', async () => {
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

    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (request: string | URL | Request) => {
        calls.push(providerUrl(request));
        return jsonResponse({ access_token: 'refreshed-facebook-suat' });
      }),
    );

    const oauth = await import('../src/services/oauth.js');
    expect(await oauth.refreshFacebookToken(page!.id)).toEqual({ expiresAt: null });
    expect(calls[0]).toBe(
      'https://graph.facebook.com/v27.0/client-business-2/system_user_access_tokens',
    );

    const [credential] = await db
      .select()
      .from(schema.socialCredentials)
      .where(eq(schema.socialCredentials.socialAccountId, page!.id));
    const bundle = JSON.parse(
      openSealed({
        ciphertext: credential!.ciphertext,
        iv: credential!.iv,
        authTag: credential!.authTag,
        keyVersion: credential!.keyVersion,
      }),
    );
    expect(bundle.accessToken).toBe('refreshed-facebook-suat');
    expect(bundle.extra.pageId).toBe('page-1');
  });

  it('does not let one platform refresh the other platform token', async () => {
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
