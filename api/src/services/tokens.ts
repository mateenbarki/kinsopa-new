import { eq, sql } from 'drizzle-orm';
import type { PlatformKey } from '@kinsopa/shared';
import { db, pool } from '../db/client.js';
import { socialAccounts, socialCredentials } from '../db/schema.js';
import { open } from '../lib/crypto.js';
import { refreshFacebookToken, refreshInstagramToken, refreshTikTokToken } from './oauth.js';

/**
 * Reading a usable access token for one connected account.
 *
 * This is the only place a token leaves `social_credentials` in clear. Callers
 * get it for the length of one provider request and must never log it, store it
 * on a row or put it in an error message: the error paths here carry provider
 * codes and account ids only.
 *
 * The bundle is whatever the connect flow sealed (see `services/oauth.ts`):
 * `accessToken`, optionally a rotating `refreshToken` for TikTok, the expiry of
 * both, and the `extra` map of provider ids the adapter needs (a Facebook
 * `pageId`, an Instagram `igUserId`).
 */

export interface TokenBundle {
  accessToken: string;
  refreshToken?: string | null;
  expiresAt?: string | null;
  refreshExpiresAt?: string | null;
  tokenType?: string;
  scope?: string;
  extra?: Record<string, string>;
}

/**
 * The account cannot be used until a person connects it again: the row is gone,
 * the sealed bundle will not open, the provider refused the refresh, or the
 * account was already flagged. The variant fails with `reconnect_needed` and the
 * account shows "Reconnect" in the app.
 */
export class ReconnectNeededError extends Error {
  readonly code = 'reconnect_needed';

  constructor(message = 'Reconnect this account to publish.') {
    super(message);
    this.name = 'ReconnectNeededError';
  }
}

export interface TokenAccess {
  token: string;
  bundle: TokenBundle;
  account: { id: string; platform: PlatformKey; externalId: string; displayName: string };
}

/** Refresh this long before the provider stops accepting the token. */
const REFRESH_WINDOW_MS = 5 * 60 * 1000;

/** How long a job waits for another job that is already refreshing this account. */
const LOCK_TIMEOUT_MS = 30_000;
const LOCK_RETRY_MS = 100;

type RefreshHelper = (accountId: string) => Promise<{ expiresAt: Date | null } | null>;

/**
 * One refresher per platform, each in its own module-level function so a change
 * to one provider cannot affect another. A platform with no refresher is one
 * whose token does not expire (or cannot be re-issued) — it has to be reconnected.
 */
const REFRESHERS: Partial<Record<PlatformKey, RefreshHelper>> = {
  instagram: refreshInstagramToken,
  facebook: refreshFacebookToken,
  tiktok: refreshTikTokToken,
};

interface AccountRow {
  id: string;
  platform: PlatformKey;
  externalId: string;
  displayName: string;
  status: string;
  ciphertext: string | null;
  iv: string | null;
  authTag: string | null;
  keyVersion: number | null;
  /** Sample accounts carry no credential at all; they must not be flagged. */
  demo: boolean;
}

async function readAccount(accountId: string): Promise<AccountRow | null> {
  const rows = await db
    .select({
      id: socialAccounts.id,
      platform: socialAccounts.platform,
      externalId: socialAccounts.externalId,
      displayName: socialAccounts.displayName,
      status: socialAccounts.status,
      ciphertext: socialCredentials.ciphertext,
      iv: socialCredentials.iv,
      authTag: socialCredentials.authTag,
      keyVersion: socialCredentials.keyVersion,
      demo: sql<boolean>`coalesce((${socialAccounts.metadata} ->> 'demo') = 'true', false)`,
    })
    .from(socialAccounts)
    .leftJoin(socialCredentials, eq(socialCredentials.socialAccountId, socialAccounts.id))
    .where(eq(socialAccounts.id, accountId))
    .limit(1);

  return rows[0] ?? null;
}

/** Flags the account so the app asks for a reconnect instead of failing forever. */
export async function markReconnectNeeded(accountId: string): Promise<void> {
  try {
    await db
      .update(socialAccounts)
      .set({ status: 'reconnect_needed', lastCheckedAt: new Date(), updatedAt: new Date() })
      .where(eq(socialAccounts.id, accountId));
  } catch (error) {
    // Best effort: the caller is already failing this publish.
    console.error('[tokens] could not flag account for reconnect', {
      accountId,
      message: error instanceof Error ? error.message : 'unknown error',
    });
  }
}

/** Normalises whatever the connect flow sealed into a bundle we can use. */
function toBundle(value: unknown): TokenBundle | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const accessToken = typeof raw.accessToken === 'string' ? raw.accessToken : '';
  if (!accessToken) return null;

  const stringOrNull = (input: unknown): string | null =>
    typeof input === 'string' && input.length > 0 ? input : null;

  const extra =
    raw.extra && typeof raw.extra === 'object'
      ? Object.fromEntries(
          Object.entries(raw.extra as Record<string, unknown>)
            .filter((entry): entry is [string, string] => typeof entry[1] === 'string')
            .map(([key, entry]) => [key, entry]),
        )
      : undefined;

  return {
    accessToken,
    refreshToken: stringOrNull(raw.refreshToken),
    expiresAt: stringOrNull(raw.expiresAt),
    refreshExpiresAt: stringOrNull(raw.refreshExpiresAt),
    tokenType: typeof raw.tokenType === 'string' ? raw.tokenType : undefined,
    scope: typeof raw.scope === 'string' ? raw.scope : undefined,
    extra,
  };
}

/**
 * A sample account never had a credential, so there is nothing to reconnect and
 * nothing to refresh: it fails with this instead of a vague "reconnect".
 */
const DEMO_ACCOUNT_MESSAGE =
  'This is a sample account, so Kinsopa cannot publish to it. Connect a real account to post.';

async function decryptBundle(row: AccountRow): Promise<TokenBundle> {
  if (!row.ciphertext || !row.iv || !row.authTag) {
    // A sample account never had a credential: flagging it for reconnect would
    // make the development demo unusable without telling anyone anything new.
    if (!row.demo) await markReconnectNeeded(row.id);
    throw new ReconnectNeededError(row.demo ? DEMO_ACCOUNT_MESSAGE : undefined);
  }

  let plaintext: string;
  try {
    plaintext = open({
      ciphertext: row.ciphertext,
      iv: row.iv,
      authTag: row.authTag,
      keyVersion: row.keyVersion ?? 1,
    });
  } catch {
    // A key rotation that lost the old key, a truncated row, a tampered tag: the
    // account has to be connected again. The failure itself is never echoed —
    // it can quote ciphertext.
    await markReconnectNeeded(row.id);
    throw new ReconnectNeededError();
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(plaintext);
  } catch {
    await markReconnectNeeded(row.id);
    throw new ReconnectNeededError();
  }

  const bundle = toBundle(parsed);
  if (!bundle) {
    await markReconnectNeeded(row.id);
    throw new ReconnectNeededError();
  }
  return bundle;
}

/** True when the token is expired or about to be. A bundle without an expiry never is. */
function needsRefresh(bundle: TokenBundle, now = Date.now()): boolean {
  if (!bundle.expiresAt) return false;
  const expiresAt = Date.parse(bundle.expiresAt);
  if (Number.isNaN(expiresAt)) return false;
  return expiresAt - now <= REFRESH_WINDOW_MS;
}

/** True when the provider's own expiry has already passed. */
function isExpired(bundle: TokenBundle, now = Date.now()): boolean {
  if (!bundle.expiresAt) return false;
  const expiresAt = Date.parse(bundle.expiresAt);
  if (Number.isNaN(expiresAt)) return false;
  return expiresAt <= now;
}

/**
 * Serialises refreshes per account across processes with a Postgres advisory
 * lock. TikTok rotates its refresh token on every call, so two jobs refreshing
 * the same account at once would leave one of them holding a token that no
 * longer exists.
 */
async function withAccountLock<T>(accountId: string, fn: () => Promise<T>): Promise<T> {
  const client = await pool.connect();
  const lockKey = `social_credentials:${accountId}`;
  let locked = false;
  try {
    const deadline = Date.now() + LOCK_TIMEOUT_MS;
    for (;;) {
      const result = await client.query<{ locked: boolean }>(
        'select pg_try_advisory_lock(hashtext($1)) as locked',
        [lockKey],
      );
      if (result.rows[0]?.locked) {
        locked = true;
        break;
      }
      if (Date.now() >= deadline) {
        throw new Error('Timed out waiting to refresh this account token.');
      }
      await new Promise((resolve) => setTimeout(resolve, LOCK_RETRY_MS));
    }
    return await fn();
  } finally {
    if (locked) {
      try {
        await client.query('select pg_advisory_unlock(hashtext($1))', [lockKey]);
      } catch {
        // The connection is about to be released; the lock dies with it.
      }
    }
    client.release();
  }
}

function toAccess(row: AccountRow, bundle: TokenBundle): TokenAccess {
  return {
    token: bundle.accessToken,
    bundle,
    account: {
      id: row.id,
      platform: row.platform,
      externalId: row.externalId,
      displayName: row.displayName,
    },
  };
}

/**
 * The token to publish with. Returns the stored one when it is still good, and
 * otherwise refreshes it under the account's lock and re-reads the row, so the
 * caller always gets the token that is now in the database.
 */
export async function accessTokenFor(accountId: string): Promise<TokenAccess> {
  const row = await readAccount(accountId);
  // No row at all: there is nothing to flag, the account is gone.
  if (!row) throw new ReconnectNeededError('This account is no longer connected.');
  // Checked before the status: a sample account has no credential to reconnect,
  // and a flag left on one would hide the only thing the user can act on.
  if (row.demo) throw new ReconnectNeededError(DEMO_ACCOUNT_MESSAGE);
  if (row.status === 'reconnect_needed') throw new ReconnectNeededError();
  if (row.status === 'disconnected') {
    throw new ReconnectNeededError('This account is no longer connected.');
  }

  const bundle = await decryptBundle(row);
  if (!needsRefresh(bundle)) return toAccess(row, bundle);

  return withAccountLock(accountId, async () => {
    // Another process may have refreshed while we waited for the lock.
    const fresh = await readAccount(accountId);
    if (!fresh) throw new ReconnectNeededError('This account is no longer connected.');
    if (fresh.status === 'reconnect_needed' || fresh.status === 'disconnected') {
      throw new ReconnectNeededError();
    }

    const current = await decryptBundle(fresh);
    if (!needsRefresh(current)) return toAccess(fresh, current);

    const refresher = REFRESHERS[fresh.platform];
    if (!refresher) {
      await markReconnectNeeded(fresh.id);
      throw new ReconnectNeededError();
    }

    // The refresher writes the new sealed bundle and, on refusal, flags the
    // account itself. It returns null either way when the account is unusable.
    const refreshed = await refresher(fresh.id);
    if (!refreshed) {
      await markReconnectNeeded(fresh.id);
      throw new ReconnectNeededError();
    }

    const updated = await readAccount(accountId);
    if (!updated) throw new ReconnectNeededError('This account is no longer connected.');
    const updatedBundle = await decryptBundle(updated);
    if (isExpired(updatedBundle)) {
      // The provider said it refreshed but the stored expiry is already in the
      // past: something is wrong with the account, not with this request.
      await markReconnectNeeded(updated.id);
      throw new ReconnectNeededError();
    }
    return toAccess(updated, updatedBundle);
  });
}
