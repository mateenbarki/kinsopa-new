import { and, eq, gt, isNull } from 'drizzle-orm';
import { PLATFORM_CAPABILITIES, platformAvailability } from '@kinsopa/shared';
import { db } from '../db/client.js';
import { oauthStates, socialAccounts, socialCredentials } from '../db/schema.js';
import { allowedOrigins, env, tokenEncryptionConfigured } from '../env.js';
import { open, randomToken, seal } from '../lib/crypto.js';
import { badRequest, unavailable } from '../lib/errors.js';
import { recordAudit } from './audit.js';

/**
 * Connecting a social account: authorize → callback → stored tokens.
 *
 * Facebook keeps Meta's Facebook Login: the stored account is a Page and the
 * token is that Page's token. Instagram does not go through a Page any more — it
 * uses Business Login for Instagram ("Instagram API with Instagram Login"), where
 * the user signs in at instagram.com and we get an Instagram user token, so the
 * account needs no Facebook Page at all. Both paths share the state row, the
 * encrypted storage and the redirect handling; the authorize URL, the token
 * endpoints and the identity lookup differ.
 */

const GRAPH_VERSION = 'v23.0';
const FACEBOOK_GRAPH_URL = `https://graph.facebook.com/${GRAPH_VERSION}`;
const FACEBOOK_DIALOG_URL = `https://www.facebook.com/${GRAPH_VERSION}/dialog/oauth`;

/**
 * Business Login for Instagram. The authorization code is exchanged on
 * api.instagram.com; the long-lived exchange, the profile and every publishing
 * call live on graph.instagram.com.
 */
const INSTAGRAM_AUTHORIZE_URL = 'https://www.instagram.com/oauth/authorize';
const INSTAGRAM_CODE_URL = 'https://api.instagram.com/oauth/access_token';
const INSTAGRAM_GRAPH_URL = `https://graph.instagram.com/${GRAPH_VERSION}`;
const INSTAGRAM_LONG_LIVED_URL = 'https://graph.instagram.com/access_token';
const INSTAGRAM_REFRESH_URL = 'https://graph.instagram.com/refresh_access_token';

/** Instagram user tokens are valid for 60 days and refresh for another 60. */
const INSTAGRAM_LONG_LIVED_SECONDS = 60 * 24 * 60 * 60;

/** `account_type` values Instagram Login returns for accounts that can publish. */
const PROFESSIONAL_ACCOUNT_TYPES = ['business', 'media_creator', 'creator'];

export const OAUTH_PLATFORMS = ['facebook', 'instagram'] as const;
export type OAuthPlatform = (typeof OAUTH_PLATFORMS)[number];

const STATE_TTL_MS = 10 * 60 * 1000;
const CONNECTIONS_PATH = '/app/connections';

export type ConnectFailureReason =
  | 'denied'
  | 'expired'
  | 'provider_error'
  | 'no_accounts'
  | 'not_configured';

export function isOAuthPlatform(value: string): value is OAuthPlatform {
  return (OAUTH_PLATFORMS as readonly string[]).includes(value);
}

/** Where the provider sends the browser back. Must match the app's registered URI. */
export function callbackUrl(platform: OAuthPlatform): string {
  return `${env.API_PUBLIC_URL.replace(/\/+$/, '')}/v1/oauth/${platform}/callback`;
}

function webUrl(path: string): string {
  const origin = (allowedOrigins[0] ?? 'http://localhost:3000').replace(/\/+$/, '');
  return `${origin}${path}`;
}

function withQuery(path: string, params: Record<string, string>): string {
  const separator = path.includes('?') ? '&' : '?';
  return `${path}${separator}${new URLSearchParams(params).toString()}`;
}

/** Only an in-app path may be used as the return address after the provider. */
function safeRedirectTo(value: string | null | undefined): string {
  if (!value) return CONNECTIONS_PATH;
  if (!value.startsWith('/') || value.startsWith('//')) return CONNECTIONS_PATH;
  return value.slice(0, 200);
}

function failureUrl(platform: string, reason: ConnectFailureReason, redirectTo = CONNECTIONS_PATH) {
  return webUrl(withQuery(redirectTo, { connect: 'failed', platform, reason }));
}

function appCredentials(platform: OAuthPlatform): { clientId: string; clientSecret: string } {
  const [idKey, secretKey] = PLATFORM_CAPABILITIES[platform].envKeys;
  const clientId = idKey ? process.env[idKey]?.trim() : undefined;
  const clientSecret = secretKey ? process.env[secretKey]?.trim() : undefined;
  if (!clientId || !clientSecret) {
    throw unavailable(
      `${PLATFORM_CAPABILITIES[platform].label} is not configured on this server yet.`,
    );
  }
  return { clientId, clientSecret };
}

/**
 * Creates a single-use state row and returns the provider's authorize URL. The
 * browser is sent there by the web app, so the signed-in request stays here.
 */
export async function startConnection(input: {
  workspaceId: string;
  userId: string;
  platform: string;
  redirectTo?: string;
}): Promise<{ authorizeUrl: string }> {
  const platform = input.platform;
  if (!isOAuthPlatform(platform)) throw badRequest('That platform cannot be connected yet.');

  const capabilities = PLATFORM_CAPABILITIES[platform];
  const availability = platformAvailability(platform, process.env, {
    enabledByFlag: capabilities.live,
  });
  if (availability.state !== 'available') {
    throw unavailable(`${capabilities.label} is not available to connect yet.`);
  }
  if (!tokenEncryptionConfigured) {
    throw unavailable('Connecting accounts is not set up on this server yet.');
  }

  const { clientId } = appCredentials(platform);
  const state = randomToken(32);

  await db.insert(oauthStates).values({
    state,
    workspaceId: input.workspaceId,
    userId: input.userId,
    platform,
    redirectTo: safeRedirectTo(input.redirectTo),
    expiresAt: new Date(Date.now() + STATE_TTL_MS),
  });

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: callbackUrl(platform),
    state,
    scope: capabilities.scopes.join(','),
    response_type: 'code',
  });

  let authorizeUrl = FACEBOOK_DIALOG_URL;
  if (platform === 'instagram') {
    authorizeUrl = INSTAGRAM_AUTHORIZE_URL;
    // Hide the "log in with Facebook" option: this integration never needs it.
    params.set('enable_fb_login', 'false');
  }

  return { authorizeUrl: `${authorizeUrl}?${params.toString()}` };
}

interface TokenResponse {
  access_token?: string;
  expires_in?: number;
  scope?: string;
}

interface InstagramTokenPayload {
  access_token?: string;
  user_id?: string;
  permissions?: string;
}

interface PageNode {
  id: string;
  name: string;
  access_token?: string;
  tasks?: string[];
  picture?: { data?: { url?: string } };
}

interface InstagramProfile {
  id?: string;
  user_id?: string;
  username?: string;
  account_type?: string;
  profile_picture_url?: string;
}

interface ResolvedAccount {
  externalId: string;
  displayName: string;
  avatarUrl: string | null;
  accessToken: string;
  /** Null when the provider token never expires (Facebook Page tokens). */
  expiresAt: Date | null;
  /** Provider ids the future adapter needs, stored on the account and in the bundle. */
  metadata: Record<string, string>;
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

/**
 * Facebook: exchanges the code for a user token, then for a long-lived one. Page
 * tokens derived from a long-lived user token do not expire on their own.
 */
async function exchangeFacebookCode(code: string): Promise<TokenResponse> {
  const { clientId, clientSecret } = appCredentials('facebook');
  const shortUrl = `${FACEBOOK_GRAPH_URL}/oauth/access_token?${new URLSearchParams({
    client_id: clientId,
    redirect_uri: callbackUrl('facebook'),
    client_secret: clientSecret,
    code,
  })}`;

  const short = (await readJson(await fetch(shortUrl))) as TokenResponse | null;
  if (!short?.access_token) throw new Error('token exchange failed');

  const longUrl = `${FACEBOOK_GRAPH_URL}/oauth/access_token?${new URLSearchParams({
    grant_type: 'fb_exchange_token',
    client_id: clientId,
    client_secret: clientSecret,
    fb_exchange_token: short.access_token,
  })}`;

  const long = (await readJson(await fetch(longUrl))) as TokenResponse | null;
  return long?.access_token ? { ...short, ...long } : short;
}

interface InstagramGrant {
  accessToken: string;
  igUserId: string;
  scope: string;
  expiresIn: number;
}

/**
 * Instagram: the code is exchanged on api.instagram.com for a one-hour token,
 * which is immediately exchanged for the 60-day token we store.
 */
async function exchangeInstagramCode(code: string): Promise<InstagramGrant> {
  const { clientId, clientSecret } = appCredentials('instagram');

  // Meta documents this exchange as a multipart form (`curl -F`), so send the
  // same shape rather than a url-encoded body.
  const form = new FormData();
  form.set('client_id', clientId);
  form.set('client_secret', clientSecret);
  form.set('grant_type', 'authorization_code');
  form.set('redirect_uri', callbackUrl('instagram'));
  form.set('code', code);

  const response = await fetch(INSTAGRAM_CODE_URL, { method: 'POST', body: form });

  // Success arrives as { data: [ { access_token, user_id, permissions } ] }.
  const body = (await readJson(response)) as
    | (InstagramTokenPayload & { data?: InstagramTokenPayload[] })
    | null;
  const short = body?.data?.[0] ?? body;
  if (!short?.access_token) throw new Error('token exchange failed');

  const longUrl = `${INSTAGRAM_LONG_LIVED_URL}?${new URLSearchParams({
    grant_type: 'ig_exchange_token',
    client_secret: clientSecret,
    access_token: short.access_token,
  })}`;
  const long = (await readJson(await fetch(longUrl))) as TokenResponse | null;
  if (!long?.access_token) throw new Error('long-lived token exchange failed');

  return {
    accessToken: long.access_token,
    igUserId: short.user_id ?? '',
    scope: short.permissions ?? '',
    expiresIn: long.expires_in ?? INSTAGRAM_LONG_LIVED_SECONDS,
  };
}

async function fetchPages(accessToken: string): Promise<PageNode[]> {
  const fields = 'id,name,access_token,tasks,picture{url}';
  const response = await fetch(
    `${FACEBOOK_GRAPH_URL}/me/accounts?${new URLSearchParams({
      fields,
      access_token: accessToken,
      limit: '100',
    })}`,
  );
  if (!response.ok) throw new Error('account lookup failed');
  const body = (await readJson(response)) as { data?: PageNode[] } | null;
  return body?.data ?? [];
}

/**
 * `user_id` is the Instagram professional account id the publishing endpoints
 * take; `id` is app-scoped, so it is only a fallback. Instagram Login only ever
 * authorizes professional accounts, so anything else is treated as unusable
 * instead of stored and failing at publish time.
 */
async function fetchInstagramProfile(accessToken: string): Promise<InstagramProfile | null> {
  const url = `${INSTAGRAM_GRAPH_URL}/me?${new URLSearchParams({
    fields: 'user_id,username,account_type,profile_picture_url',
    access_token: accessToken,
  })}`;
  const response = await fetch(url);
  if (!response.ok) throw new Error('account lookup failed');
  const body = (await readJson(response)) as
    | (InstagramProfile & { data?: InstagramProfile[] })
    | null;
  return body?.data?.[0] ?? body ?? null;
}

/**
 * One stored account per Page. A Page the user cannot publish to is skipped,
 * not an error.
 */
function resolveFacebookAccounts(pages: PageNode[]): ResolvedAccount[] {
  return pages
    .filter((page) => page.access_token && (!page.tasks || page.tasks.includes('CREATE_CONTENT')))
    .map((page) => ({
      externalId: page.id,
      displayName: page.name,
      avatarUrl: page.picture?.data?.url ?? null,
      accessToken: page.access_token as string,
      expiresAt: null,
      metadata: { pageId: page.id },
    }));
}

function resolveInstagramAccount(
  profile: InstagramProfile | null,
  grant: InstagramGrant,
): ResolvedAccount[] {
  const igUserId = profile?.user_id ?? profile?.id ?? grant.igUserId;
  if (!igUserId) return [];

  const accountType = profile?.account_type ?? '';
  if (accountType && !PROFESSIONAL_ACCOUNT_TYPES.includes(accountType.toLowerCase())) return [];

  return [
    {
      externalId: igUserId,
      displayName: profile?.username ? `@${profile.username}` : 'Instagram',
      avatarUrl: profile?.profile_picture_url ?? null,
      accessToken: grant.accessToken,
      expiresAt: new Date(Date.now() + grant.expiresIn * 1000),
      metadata: {
        igUserId,
        loginType: 'instagram',
        ...(accountType ? { accountType } : {}),
      },
    },
  ];
}

/** Upserts the account row and its encrypted token bundle. */
async function storeAccounts(input: {
  workspaceId: string;
  platform: OAuthPlatform;
  scope: string;
  accounts: ResolvedAccount[];
}): Promise<number> {
  const scopes = input.scope.split(/[\s,]+/).filter(Boolean);

  await db.transaction(async (tx) => {
    for (const account of input.accounts) {
      const sealed = seal(
        JSON.stringify({
          accessToken: account.accessToken,
          refreshToken: null,
          expiresAt: account.expiresAt?.toISOString() ?? null,
          refreshExpiresAt: null,
          tokenType: 'bearer',
          scope: input.scope,
          extra: account.metadata,
        }),
      );

      const values = {
        workspaceId: input.workspaceId,
        platform: input.platform,
        externalId: account.externalId,
        displayName: account.displayName,
        avatarUrl: account.avatarUrl,
        status: 'connected' as const,
        scopes,
        tokenExpiresAt: account.expiresAt,
        lastCheckedAt: new Date(),
        metadata: account.metadata,
      };

      const [row] = await tx
        .insert(socialAccounts)
        .values(values)
        .onConflictDoUpdate({
          target: [
            socialAccounts.workspaceId,
            socialAccounts.platform,
            socialAccounts.externalId,
          ],
          set: {
            displayName: values.displayName,
            avatarUrl: values.avatarUrl,
            status: values.status,
            scopes: values.scopes,
            tokenExpiresAt: values.tokenExpiresAt,
            lastCheckedAt: values.lastCheckedAt,
            metadata: values.metadata,
            updatedAt: new Date(),
          },
        })
        .returning({ id: socialAccounts.id });

      const accountId = row?.id;
      if (!accountId) throw new Error('account upsert returned no row');

      await tx
        .insert(socialCredentials)
        .values({ socialAccountId: accountId, ...sealed })
        .onConflictDoUpdate({
          target: socialCredentials.socialAccountId,
          set: {
            ciphertext: sealed.ciphertext,
            iv: sealed.iv,
            authTag: sealed.authTag,
            keyVersion: sealed.keyVersion,
            updatedAt: new Date(),
          },
        });
    }
  });

  return input.accounts.length;
}

/**
 * Finishes a connection. Never throws: every outcome becomes a redirect back to
 * the app with a short flag, so the browser is never left on a JSON error.
 */
export async function completeConnection(input: {
  platform: string;
  code?: string;
  state?: string;
  error?: string;
  ip?: string | null;
}): Promise<{ redirectUrl: string }> {
  try {
    return await runComplete(input);
  } catch (error) {
    // Provider bodies can echo secrets, so only the error type is logged.
    console.error(
      '[oauth] connect failed',
      input.platform,
      error instanceof Error ? error.name : 'unknown',
    );
    return { redirectUrl: failureUrl(input.platform, 'provider_error') };
  }
}

async function runComplete(input: {
  platform: string;
  code?: string;
  state?: string;
  error?: string;
  ip?: string | null;
}): Promise<{ redirectUrl: string }> {
  const platform = input.platform;
  if (!isOAuthPlatform(platform)) return { redirectUrl: failureUrl(platform, 'not_configured') };

  // Single use: the row is claimed in the same statement that validates it.
  const stateRow = input.state
    ? (
        await db
          .update(oauthStates)
          .set({ consumedAt: new Date() })
          .where(
            and(
              eq(oauthStates.state, input.state),
              isNull(oauthStates.consumedAt),
              gt(oauthStates.expiresAt, new Date()),
            ),
          )
          .returning()
      )[0]
    : undefined;

  if (!stateRow || stateRow.platform !== platform) {
    return { redirectUrl: failureUrl(platform, 'expired') };
  }

  const redirectTo = safeRedirectTo(stateRow.redirectTo);
  if (input.error) {
    const reason: ConnectFailureReason =
      input.error === 'access_denied' ? 'denied' : 'provider_error';
    return { redirectUrl: failureUrl(platform, reason, redirectTo) };
  }
  if (!input.code) return { redirectUrl: failureUrl(platform, 'provider_error', redirectTo) };
  if (!tokenEncryptionConfigured) {
    return { redirectUrl: failureUrl(platform, 'not_configured', redirectTo) };
  }

  let accounts: ResolvedAccount[];
  let scope: string;

  if (platform === 'instagram') {
    const grant = await exchangeInstagramCode(input.code);
    accounts = resolveInstagramAccount(await fetchInstagramProfile(grant.accessToken), grant);
    scope = grant.scope || PLATFORM_CAPABILITIES.instagram.scopes.join(' ');
  } else {
    const token = await exchangeFacebookCode(input.code);
    accounts = resolveFacebookAccounts(await fetchPages(token.access_token as string));
    scope = token.scope ?? PLATFORM_CAPABILITIES[platform].scopes.join(' ');
  }

  if (accounts.length === 0) {
    return { redirectUrl: failureUrl(platform, 'no_accounts', redirectTo) };
  }

  const count = await storeAccounts({
    workspaceId: stateRow.workspaceId,
    platform,
    scope,
    accounts,
  });

  await recordAudit({
    workspaceId: stateRow.workspaceId,
    actorUserId: stateRow.userId,
    action: 'connection.connect',
    targetType: 'social_account',
    metadata: { platform, accounts: count },
    ip: input.ip ?? null,
  });

  return {
    redirectUrl: webUrl(withQuery(redirectTo, { connected: platform })),
  };
}

/**
 * Refreshes a stored Instagram long-lived token for another 60 days. Instagram
 * user tokens expire (Page tokens do not), so the publishing engine calls this
 * before a publish and a scheduled job can call it monthly. Returns the new
 * expiry, or null when the account has to be connected again.
 */
export async function refreshInstagramToken(accountId: string): Promise<Date | null> {
  const [row] = await db
    .select({
      platform: socialAccounts.platform,
      ciphertext: socialCredentials.ciphertext,
      iv: socialCredentials.iv,
      authTag: socialCredentials.authTag,
      keyVersion: socialCredentials.keyVersion,
    })
    .from(socialAccounts)
    .innerJoin(socialCredentials, eq(socialCredentials.socialAccountId, socialAccounts.id))
    .where(eq(socialAccounts.id, accountId));

  if (!row || row.platform !== 'instagram') return null;

  const bundle = JSON.parse(
    open({
      ciphertext: row.ciphertext,
      iv: row.iv,
      authTag: row.authTag,
      keyVersion: row.keyVersion,
    }),
  ) as { accessToken?: string; extra?: Record<string, string> } & Record<string, unknown>;

  // Only Instagram-Login tokens refresh this way; a Page token from an older
  // Facebook-Login connection has no expiry to extend.
  if (!bundle.accessToken || bundle.extra?.loginType !== 'instagram') return null;

  const url = `${INSTAGRAM_REFRESH_URL}?${new URLSearchParams({
    grant_type: 'ig_refresh_token',
    access_token: bundle.accessToken,
  })}`;
  const response = await fetch(url);
  const refreshed = (await readJson(response)) as TokenResponse | null;

  if (!response.ok || !refreshed?.access_token) {
    // The provider refused the token: the user has to sign in to Instagram again.
    await db
      .update(socialAccounts)
      .set({ status: 'reconnect_needed', lastCheckedAt: new Date(), updatedAt: new Date() })
      .where(eq(socialAccounts.id, accountId));
    return null;
  }

  const expiresIn = refreshed.expires_in ?? INSTAGRAM_LONG_LIVED_SECONDS;
  const expiresAt = new Date(Date.now() + expiresIn * 1000);
  const sealed = seal(
    JSON.stringify({
      ...bundle,
      accessToken: refreshed.access_token,
      expiresAt: expiresAt.toISOString(),
    }),
  );

  await db.transaction(async (tx) => {
    await tx
      .update(socialCredentials)
      .set({ ...sealed, updatedAt: new Date() })
      .where(eq(socialCredentials.socialAccountId, accountId));
    await tx
      .update(socialAccounts)
      .set({
        tokenExpiresAt: expiresAt,
        status: 'connected',
        lastCheckedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(socialAccounts.id, accountId));
  });

  return expiresAt;
}
