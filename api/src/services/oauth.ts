import { and, eq, gt, isNull } from 'drizzle-orm';
import { PLATFORM_CAPABILITIES, platformAvailability } from '@kinsopa/shared';
import { db } from '../db/client.js';
import { oauthStates, socialAccounts, socialCredentials } from '../db/schema.js';
import { allowedOrigins, env, tokenEncryptionConfigured } from '../env.js';
import { randomToken, seal } from '../lib/crypto.js';
import { badRequest, unavailable } from '../lib/errors.js';
import { recordAudit } from './audit.js';

/**
 * Connecting a social account: authorize → callback → stored tokens.
 *
 * Facebook and Instagram share Meta's Facebook Login, so one implementation
 * covers both; the difference is the app credentials, the scopes and whether we
 * keep the Page itself or the Instagram account behind it.
 */

const GRAPH_VERSION = 'v23.0';
const GRAPH_URL = `https://graph.facebook.com/${GRAPH_VERSION}`;
const DIALOG_URL = `https://www.facebook.com/${GRAPH_VERSION}/dialog/oauth`;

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

  return { authorizeUrl: `${DIALOG_URL}?${params.toString()}` };
}

interface TokenResponse {
  access_token?: string;
  expires_in?: number;
  scope?: string;
}

interface PageNode {
  id: string;
  name: string;
  access_token?: string;
  tasks?: string[];
  picture?: { data?: { url?: string } };
  instagram_business_account?: {
    id: string;
    username?: string;
    profile_picture_url?: string;
  };
}

interface ResolvedAccount {
  externalId: string;
  displayName: string;
  avatarUrl: string | null;
  accessToken: string;
  pageId: string;
  igUserId?: string;
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

/**
 * Exchanges the code for a user token, then for a long-lived one. Page tokens
 * derived from a long-lived user token do not expire on their own.
 */
async function exchangeCode(platform: OAuthPlatform, code: string): Promise<TokenResponse> {
  const { clientId, clientSecret } = appCredentials(platform);
  const shortUrl = `${GRAPH_URL}/oauth/access_token?${new URLSearchParams({
    client_id: clientId,
    redirect_uri: callbackUrl(platform),
    client_secret: clientSecret,
    code,
  })}`;

  const short = (await readJson(await fetch(shortUrl))) as TokenResponse | null;
  if (!short?.access_token) throw new Error('token exchange failed');

  const longUrl = `${GRAPH_URL}/oauth/access_token?${new URLSearchParams({
    grant_type: 'fb_exchange_token',
    client_id: clientId,
    client_secret: clientSecret,
    fb_exchange_token: short.access_token,
  })}`;

  const long = (await readJson(await fetch(longUrl))) as TokenResponse | null;
  return long?.access_token ? { ...short, ...long } : short;
}

async function fetchPages(accessToken: string): Promise<PageNode[]> {
  const fields =
    'id,name,access_token,tasks,picture{url},instagram_business_account{id,username,profile_picture_url}';
  const response = await fetch(
    `${GRAPH_URL}/me/accounts?${new URLSearchParams({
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
 * One stored account per Page (Facebook) or per professional Instagram account
 * behind a Page. A Page the user cannot publish to is skipped, not an error.
 */
function resolveAccounts(platform: OAuthPlatform, pages: PageNode[]): ResolvedAccount[] {
  if (platform === 'facebook') {
    return pages
      .filter((page) => page.access_token && (!page.tasks || page.tasks.includes('CREATE_CONTENT')))
      .map((page) => ({
        externalId: page.id,
        displayName: page.name,
        avatarUrl: page.picture?.data?.url ?? null,
        accessToken: page.access_token as string,
        pageId: page.id,
      }));
  }

  return pages
    .filter((page) => page.access_token && page.instagram_business_account?.id)
    .map((page) => {
      const instagram = page.instagram_business_account!;
      return {
        externalId: instagram.id,
        displayName: instagram.username ? `@${instagram.username}` : page.name,
        avatarUrl: instagram.profile_picture_url ?? null,
        accessToken: page.access_token as string,
        pageId: page.id,
        igUserId: instagram.id,
      };
    });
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
      const extra: Record<string, string> = { pageId: account.pageId };
      if (account.igUserId) extra.igUserId = account.igUserId;

      const sealed = seal(
        JSON.stringify({
          accessToken: account.accessToken,
          refreshToken: null,
          expiresAt: null,
          refreshExpiresAt: null,
          tokenType: 'bearer',
          scope: input.scope,
          extra,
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
        tokenExpiresAt: null,
        lastCheckedAt: new Date(),
        metadata: extra,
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

  const token = await exchangeCode(platform, input.code);
  const pages = await fetchPages(token.access_token as string);
  const accounts = resolveAccounts(platform, pages);
  if (accounts.length === 0) {
    return { redirectUrl: failureUrl(platform, 'no_accounts', redirectTo) };
  }

  const count = await storeAccounts({
    workspaceId: stateRow.workspaceId,
    platform,
    scope: token.scope ?? PLATFORM_CAPABILITIES[platform].scopes.join(' '),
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
