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
 * Both Meta integrations are Facebook Login for Business configurations of the
 * same Meta app, and each platform has its own configuration and its own flow:
 *
 * - Facebook is a configuration whose token type is a System-user access token
 *   and whose assets are Facebook Pages. The stored account is a Page, and the
 *   credential is the Business Integration System User access token (SUAT) that
 *   acts on the Pages the client assigned to it — Meta returns no Page access
 *   token on this path, so none is expected.
 * - Instagram is the Instagram API with Unified Login: the user logs in with
 *   Instagram (no Facebook Page anywhere), and the Instagram professional
 *   accounts they shared are read from the business portfolio behind the same
 *   kind of SUAT.
 *
 * Both paths share the state row, the encrypted storage and the redirect
 * handling; the authorize URL, the token exchange and the identity lookup
 * differ, and neither platform reads the other's configuration.
 */

/** The Facebook Login for Business dialog both Meta flows open. */
const FACEBOOK_DIALOG_URL = 'https://www.facebook.com/v23.0/dialog/oauth';
/**
 * Graph host for the Facebook Pages flow, pinned to the version Meta documents
 * for it. Instagram keeps its own constant below: the two are separate on
 * purpose, so bumping one flow's version cannot change the other's requests.
 */
const FACEBOOK_GRAPH_URL = 'https://graph.facebook.com/v27.0';

/**
 * Instagram API with Unified Login. It is built on Facebook Login for Business:
 * the same dialog offers "log in with Instagram" or Facebook, the app passes a
 * configuration id instead of scopes, and the code is exchanged with the Meta
 * app credentials. Every call after that goes to graph.facebook.com with the
 * Instagram professional account id in the path. Pinned to the version Meta
 * documents for this setup; the Facebook Pages path keeps its own version.
 */
const INSTAGRAM_GRAPH_URL = 'https://graph.facebook.com/v27.0';
/** Marks a token bundle that belongs to Unified Login, not to a Page. */
const INSTAGRAM_LOGIN_TYPE = 'instagram-unified';
/** Marks a token bundle that is a Facebook Pages SUAT, not an Instagram one. */
const FACEBOOK_LOGIN_TYPE = 'facebook-unified';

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

/** The App Dashboard configuration that lists Instagram's permissions and assets. */
function instagramConfigId(): string {
  const configId = process.env.INSTAGRAM_LOGIN_CONFIG_ID?.trim();
  if (!configId) throw unavailable('Instagram is not configured on this server yet.');
  return configId;
}

/**
 * The second configuration in the same Meta app: System-user access token, the
 * Facebook Page asset, and the Page permissions. It is never the Instagram
 * configuration — a configuration's assets and token type are fixed when it is
 * created, so the two cannot be one.
 */
function facebookConfigId(): string {
  const configId = process.env.FACEBOOK_LOGIN_CONFIG_ID?.trim();
  if (!configId) throw unavailable('Facebook is not configured on this server yet.');
  return configId;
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
    response_type: 'code',
  });

  let authorizeUrl = FACEBOOK_DIALOG_URL;
  if (platform === 'instagram') {
    // Unified Login asks for the permissions in the App Dashboard configuration,
    // so it sends config_id instead of scope. prompt=login keeps both the
    // Instagram and Facebook options on the dialog, so a user who is already
    // signed in to Facebook can still choose to log in with Instagram.
    params.set('config_id', instagramConfigId());
    params.set('prompt', 'login');
  } else {
    // Facebook asks for its Pages through its own configuration, so it sends
    // config_id as well. A SUAT configuration requires the authorization code
    // grant (already set above) and takes its permissions from the dashboard.
    params.set('config_id', facebookConfigId());
    params.set('prompt', 'login');
  }

  return { authorizeUrl: `${authorizeUrl}?${params.toString()}` };
}

interface TokenResponse {
  access_token?: string;
  expires_in?: number;
  scope?: string;
}

/**
 * A Page assigned to the business integration system user. `access_token` is
 * deliberately absent: Meta documents `tasks` and `permitted_tasks` on this edge
 * and no Page token, and the SUAT is the credential that acts on the Page.
 */
interface AssignedPage {
  id: string;
  name: string;
  tasks?: string[];
  picture?: { data?: { url?: string } };
}

/** One Instagram professional account the client shared with our app. */
interface AssignedInstagramAccount {
  id: string;
  username?: string;
}

interface ResolvedAccount {
  externalId: string;
  displayName: string;
  avatarUrl: string | null;
  accessToken: string;
  /** Null when the configuration issues a token that does not expire. */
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

/** Meta's own error fields: the only part of a failed body that is ever logged. */
interface GraphErrorFields {
  code?: number;
  subcode?: number;
  type?: string;
  message?: string;
  traceId?: string;
}

/** Which provider call failed, for the log line. */
type ProviderStep = 'token exchange' | 'account lookup';

/**
 * A failed provider call. It carries Meta's error fields and the HTTP status so
 * the log names the cause; it never holds the request URL, the code or a token.
 */
class ProviderError extends Error {
  readonly step: ProviderStep;
  readonly status: number | null;
  readonly graph: GraphErrorFields | null;

  constructor(step: ProviderStep, status: number | null, graph: GraphErrorFields | null) {
    super(graph?.message ? `${step} failed: ${graph.message}` : `${step} failed`);
    this.name = 'ProviderError';
    this.step = step;
    this.status = status;
    this.graph = graph;
  }
}

/**
 * Reads a Graph response and throws with Meta's error fields when the call
 * failed. Without this a rejected exchange looks exactly like an empty answer.
 */
async function readGraph(response: Response, step: ProviderStep): Promise<Record<string, unknown>> {
  const body = (await readJson(response)) as
    | ({
        error?: {
          message?: string;
          type?: string;
          code?: number;
          error_subcode?: number;
          fbtrace_id?: string;
        };
      } & Record<string, unknown>)
    | null;

  const error = body?.error;
  if (!response.ok || error) {
    throw new ProviderError(
      step,
      response.status,
      error
        ? {
            code: error.code,
            subcode: error.error_subcode,
            type: error.type,
            message: error.message,
            traceId: error.fbtrace_id,
          }
        : null,
    );
  }

  return body ?? {};
}

/**
 * Facebook: the same Facebook Login for Business exchange Instagram uses, with
 * the Facebook configuration's app credentials and the exact redirect URI the
 * authorize request sent. The result is a Business Integration System User
 * access token, not a user token, so there is no second exchange to make it
 * long-lived — its lifetime is the configuration's.
 */
async function exchangeFacebookCode(code: string): Promise<SystemUserGrant> {
  const { clientId, clientSecret } = appCredentials('facebook');

  const url = `${FACEBOOK_GRAPH_URL}/oauth/access_token?${new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    redirect_uri: callbackUrl('facebook'),
    code,
  })}`;

  const token = (await readGraph(await fetch(url), 'token exchange')) as TokenResponse;
  if (!token.access_token) throw new ProviderError('token exchange', null, null);

  const expiresIn = token.expires_in && token.expires_in > 0 ? token.expires_in : null;
  return {
    accessToken: token.access_token,
    expiresAt: expiresIn ? new Date(Date.now() + expiresIn * 1000) : null,
  };
}

/** What either Meta configuration hands back: one token, one lifetime. */
interface SystemUserGrant {
  accessToken: string;
  /** Null when the App Dashboard configuration issues non-expiring tokens. */
  expiresAt: Date | null;
}

/**
 * Unified Login exchanges the code on the Facebook Login for Business endpoint,
 * with the Meta app id and secret — not the Instagram product's credentials.
 *
 * `redirect_uri` is required there and must be the exact URI the authorize
 * request sent, so it is built from the same `callbackUrl` call. Leaving it out
 * makes Meta reject the code and the connection fails with no usable detail.
 */
async function exchangeInstagramCode(code: string): Promise<SystemUserGrant> {
  const { clientId, clientSecret } = appCredentials('instagram');

  const url = `${INSTAGRAM_GRAPH_URL}/oauth/access_token?${new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    redirect_uri: callbackUrl('instagram'),
    code,
  })}`;

  const token = (await readGraph(await fetch(url), 'token exchange')) as TokenResponse;
  if (!token.access_token) throw new ProviderError('token exchange', null, null);

  const expiresIn = token.expires_in && token.expires_in > 0 ? token.expires_in : null;
  return {
    accessToken: token.access_token,
    expiresAt: expiresIn ? new Date(Date.now() + expiresIn * 1000) : null,
  };
}

/**
 * The token belongs to the client's business portfolio, so `/me` answers with the
 * business integration system user, not a person. The Pages we may publish to are
 * the ones the client assigned to that system user: Meta documents the
 * `/{user-id}/assigned_pages` edge as "pages that are assigned to this business
 * scoped user", and it is the only Pages edge documented for a business-scoped
 * token. `/me/accounts` is the user-token edge and is not called here.
 *
 * The client business id is read alongside it: the SUAT is re-issued through it.
 */
async function fetchFacebookPages(
  accessToken: string,
): Promise<{ clientBusinessId: string; pages: AssignedPage[] }> {
  const meUrl = `${FACEBOOK_GRAPH_URL}/me?${new URLSearchParams({
    fields: 'client_business_id',
    access_token: accessToken,
  })}`;
  const me = (await readGraph(await fetch(meUrl), 'account lookup')) as {
    client_business_id?: string;
  };

  const pagesUrl = `${FACEBOOK_GRAPH_URL}/me/assigned_pages?${new URLSearchParams({
    fields: 'id,name,tasks,picture{url}',
    access_token: accessToken,
    limit: '100',
  })}`;
  const body = (await readGraph(await fetch(pagesUrl), 'account lookup')) as {
    data?: AssignedPage[];
  };

  return { clientBusinessId: me.client_business_id ?? '', pages: body.data ?? [] };
}

/**
 * The token belongs to the client's business portfolio, so `/me` answers with the
 * business integration system user, not an Instagram account: the accounts we may
 * publish to are the ones the client shared during onboarding.
 */
async function fetchInstagramAccounts(
  accessToken: string,
): Promise<{ clientBusinessId: string; accounts: AssignedInstagramAccount[] }> {
  const meUrl = `${INSTAGRAM_GRAPH_URL}/me?${new URLSearchParams({
    fields: 'client_business_id',
    access_token: accessToken,
  })}`;
  const me = (await readGraph(await fetch(meUrl), 'account lookup')) as {
    client_business_id?: string;
  };

  const accountsUrl = `${INSTAGRAM_GRAPH_URL}/me/assigned_instagram_accounts?${new URLSearchParams(
    { fields: 'id,username', access_token: accessToken, limit: '100' },
  )}`;
  const body = (await readGraph(await fetch(accountsUrl), 'account lookup')) as {
    data?: AssignedInstagramAccount[];
  };

  return { clientBusinessId: me.client_business_id ?? '', accounts: body.data ?? [] };
}

/**
 * One stored account per Page the client assigned, all carrying the same SUAT:
 * the token is scoped to the business portfolio, not to a single Page. A Page
 * the client cannot publish to is skipped, not an error.
 */
function resolveFacebookPages(input: {
  grant: SystemUserGrant;
  clientBusinessId: string;
  pages: AssignedPage[];
}): ResolvedAccount[] {
  const configId = process.env.FACEBOOK_LOGIN_CONFIG_ID?.trim() ?? '';

  return input.pages
    .filter((page) => page.id && (!page.tasks || page.tasks.includes('CREATE_CONTENT')))
    .map((page) => ({
      externalId: page.id,
      displayName: page.name,
      avatarUrl: page.picture?.data?.url ?? null,
      accessToken: input.grant.accessToken,
      expiresAt: input.grant.expiresAt,
      metadata: {
        pageId: page.id,
        loginType: FACEBOOK_LOGIN_TYPE,
        configId,
        ...(input.clientBusinessId ? { clientBusinessId: input.clientBusinessId } : {}),
      },
    }));
}

/**
 * One stored account per Instagram account the client shared. A client can share
 * several, and the single token covers all of them.
 */
function resolveInstagramAccounts(input: {
  grant: SystemUserGrant;
  clientBusinessId: string;
  accounts: AssignedInstagramAccount[];
}): ResolvedAccount[] {
  const configId = process.env.INSTAGRAM_LOGIN_CONFIG_ID?.trim() ?? '';

  return input.accounts
    .filter((account) => account.id)
    .map((account) => ({
      externalId: account.id,
      displayName: account.username ? `@${account.username}` : 'Instagram',
      avatarUrl: null,
      accessToken: input.grant.accessToken,
      expiresAt: input.grant.expiresAt,
      metadata: {
        igUserId: account.id,
        loginType: INSTAGRAM_LOGIN_TYPE,
        configId,
        ...(input.clientBusinessId ? { clientBusinessId: input.clientBusinessId } : {}),
      },
    }));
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
 * Removes anything credential-shaped from text before it reaches the log: Meta
 * echoes request parameters back in some errors, and a failed fetch can quote
 * the URL it was given.
 */
function scrub(text: string): string {
  return text.replace(
    /(client_secret|access_token|fb_exchange_token|code)=[^&\s"']+/g,
    '$1=[redacted]',
  );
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
    // The authorization code and the tokens never reach the log; the provider's
    // own error fields, the exception and the stack do, so a failure is
    // diagnosable from the log line alone.
    console.error('[oauth] connect failed', {
      platform: input.platform,
      name: error instanceof Error ? error.name : 'unknown',
      message: error instanceof Error ? scrub(error.message) : String(error),
      ...(error instanceof ProviderError
        ? { step: error.step, status: error.status, graph: error.graph }
        : {}),
      stack: error instanceof Error && error.stack ? scrub(error.stack) : undefined,
    });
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
    const shared = await fetchInstagramAccounts(grant.accessToken);
    accounts = resolveInstagramAccounts({
      grant,
      clientBusinessId: shared.clientBusinessId,
      accounts: shared.accounts,
    });
    // The token carries every permission the App Dashboard configuration asks for.
    scope = PLATFORM_CAPABILITIES.instagram.scopes.join(' ');
  } else {
    const grant = await exchangeFacebookCode(input.code);
    const assigned = await fetchFacebookPages(grant.accessToken);
    accounts = resolveFacebookPages({
      grant,
      clientBusinessId: assigned.clientBusinessId,
      pages: assigned.pages,
    });
    // The token carries every permission the configuration asks for.
    scope = PLATFORM_CAPABILITIES.facebook.scopes.join(' ');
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
 * Re-issues a stored Instagram token through the Business Integration System User
 * Access Token API. A Unified Login configuration defaults to a token that never
 * expires, so this only has work to do when the App Dashboard configuration sets
 * an expiry. Returns the new expiry (null when the token does not expire), or
 * null when the account has to be connected again.
 */
export async function refreshInstagramToken(
  accountId: string,
): Promise<{ expiresAt: Date | null } | null> {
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

  const clientBusinessId = bundle.extra?.clientBusinessId;
  // A Page token has no business portfolio to re-issue it, and a token from the
  // retired Instagram Login flow cannot be refreshed here either.
  if (!bundle.accessToken || bundle.extra?.loginType !== INSTAGRAM_LOGIN_TYPE) return null;
  if (!clientBusinessId) return null;

  const { clientId, clientSecret } = appCredentials('instagram');
  const response = await fetch(
    `${INSTAGRAM_GRAPH_URL}/${clientBusinessId}/system_user_access_tokens`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        // App access token: the business portfolio belongs to the client.
        access_token: `${clientId}|${clientSecret}`,
        fetch_only: 'true',
        scope: PLATFORM_CAPABILITIES.instagram.scopes.join(','),
      }),
    },
  );
  const refreshed = (await readJson(response)) as TokenResponse | null;

  if (!response.ok || !refreshed?.access_token) {
    // The provider refused the token: the user has to sign in to Instagram again.
    await db
      .update(socialAccounts)
      .set({ status: 'reconnect_needed', lastCheckedAt: new Date(), updatedAt: new Date() })
      .where(eq(socialAccounts.id, accountId));
    return null;
  }

  const expiresIn = refreshed.expires_in && refreshed.expires_in > 0 ? refreshed.expires_in : null;
  const expiresAt = expiresIn ? new Date(Date.now() + expiresIn * 1000) : null;
  const sealed = seal(
    JSON.stringify({
      ...bundle,
      accessToken: refreshed.access_token,
      expiresAt: expiresAt?.toISOString() ?? null,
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

  return { expiresAt };
}

/**
 * Re-issues a stored Facebook SUAT through the Business Integration System User
 * Access Token API, using the client business id captured at connect time. Like
 * the Instagram one it only has work to do when the configuration sets an
 * expiry; a non-expiring token is reported as such. Returns null when the account
 * has to be connected again.
 *
 * Deliberately a separate function from `refreshInstagramToken`: the two
 * platforms hold separate accounts, separate configurations and separate token
 * bundles, so a change to one must not be able to affect the other.
 */
export async function refreshFacebookToken(
  accountId: string,
): Promise<{ expiresAt: Date | null } | null> {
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

  if (!row || row.platform !== 'facebook') return null;

  const bundle = JSON.parse(
    open({
      ciphertext: row.ciphertext,
      iv: row.iv,
      authTag: row.authTag,
      keyVersion: row.keyVersion,
    }),
  ) as { accessToken?: string; extra?: Record<string, string> } & Record<string, unknown>;

  const clientBusinessId = bundle.extra?.clientBusinessId;
  // An account stored by the retired user-token flow has no business portfolio to
  // re-issue it, and a Page token could not be refreshed here either.
  if (!bundle.accessToken || bundle.extra?.loginType !== FACEBOOK_LOGIN_TYPE) return null;
  if (!clientBusinessId) return null;

  const { clientId, clientSecret } = appCredentials('facebook');
  const response = await fetch(
    `${FACEBOOK_GRAPH_URL}/${clientBusinessId}/system_user_access_tokens`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        // App access token: the business portfolio belongs to the client.
        access_token: `${clientId}|${clientSecret}`,
        fetch_only: 'true',
        scope: PLATFORM_CAPABILITIES.facebook.scopes.join(','),
      }),
    },
  );
  const refreshed = (await readJson(response)) as TokenResponse | null;

  if (!response.ok || !refreshed?.access_token) {
    // The provider refused the token: the user has to connect Facebook again.
    await db
      .update(socialAccounts)
      .set({ status: 'reconnect_needed', lastCheckedAt: new Date(), updatedAt: new Date() })
      .where(eq(socialAccounts.id, accountId));
    return null;
  }

  const expiresIn = refreshed.expires_in && refreshed.expires_in > 0 ? refreshed.expires_in : null;
  const expiresAt = expiresIn ? new Date(Date.now() + expiresIn * 1000) : null;
  const sealed = seal(
    JSON.stringify({
      ...bundle,
      accessToken: refreshed.access_token,
      expiresAt: expiresAt?.toISOString() ?? null,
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

  return { expiresAt };
}
