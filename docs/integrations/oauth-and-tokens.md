# OAuth, tokens and account lifecycle

How a social account gets connected, stored, refreshed and removed. The whole layer is built
for Facebook, Instagram and TikTok; the other platforms have no provider code yet.

---

## 1. What already exists

| Piece | File | Notes |
| --- | --- | --- |
| `oauth_states` table | `api/src/db/schema.ts` | `state` (unique), `workspace_id`, `user_id`, `platform`, `code_verifier`, `redirect_to`, `expires_at`, `consumed_at` |
| `social_accounts` table | same | One row per connected account. Unique on `(workspace_id, platform, external_id)` |
| `social_credentials` table | same | One row per account: `ciphertext`, `iv`, `auth_tag`, `key_version`. Tokens exist nowhere else |
| `seal` / `open` | `api/src/lib/crypto.ts` | AES-256-GCM with a fresh 12-byte IV per value and the tag stored beside it |
| `randomToken` | same | 32 random bytes, base64url — for `state` |
| `constantTimeEquals` | same | For comparing state and any provider-supplied token |
| `disconnectAccount` | `api/src/services/connections.ts` | Deletes the account; credentials cascade away |
| Start route | `api/src/routes/connections.ts` | `POST /v1/workspaces/:workspaceId/connections/:platform/start` → `{ authorizeUrl }` |
| Callback route | `api/src/routes/oauth.ts` | `GET /v1/oauth/:platform/callback?code&state` |
| Connect flow | `api/src/services/oauth.ts` | State row, authorize URL, code exchange, Page / Instagram account lookup, encrypted storage |

The start route answers with the authorize URL instead of redirecting, because the browser
cannot attach the session token to a top-level navigation: the web app calls it, then sends
the browser to the returned URL itself.

Reading a token back for a publish is `accessTokenFor()` in `api/src/services/tokens.ts`:
it decrypts the bundle, refreshes it under a per-account Postgres advisory lock when it is
close to expiry, and flags the account `reconnect_needed` when the provider refuses.
A sample (demo) account has no credential at all and is never flagged — it fails with
"This is a sample account…" instead.

Missing: revocation at the provider on disconnect, provider data-deletion callbacks, and
provider code for every platform except Facebook, Instagram and TikTok.

## 2. The token bundle

`social_credentials` stores **one encrypted JSON string**, so a provider that rotates several
values (short-lived + refresh token, page token + user token) still fits one row.

```jsonc
{
  "accessToken": "…",
  "refreshToken": "…",           // when the provider issues one
  "expiresAt": "2026-12-30T15:48:00.000Z", // access token expiry, or null if non-expiring
  "refreshExpiresAt": null,      // when the provider expires the refresh token too
  "tokenType": "bearer",
  "scope": "pages_manage_posts pages_show_list",
  // provider-specific ids the adapter needs: pageId, loginType:
  // "facebook-unified", configId and clientBusinessId for a Facebook Page;
  // igUserId, loginType: "instagram-unified", configId and clientBusinessId
  // for Instagram; openId, unionId and loginType: "tiktok-login-kit" for TikTok
  "extra": { "pageId": "123" }
}
```

TikTok is the only provider that fills `refreshToken` and `refreshExpiresAt`: its access token
lives 24 hours and the refresh token is rotated on every refresh, so the rotated value must be
written back or the account breaks (`refreshTikTokToken()`).

Both Meta platforms store a **Business Integration System User access token** (SUAT) from
their own Facebook Login for Business configuration — Facebook's asks for a Facebook Page
asset, Instagram's for an Instagram account. Neither expires unless its configuration sets an
expiry, so `expiresAt` is usually null and the account row mirrors it in `token_expires_at`.
A Facebook row carries the SUAT itself, not a Page access token. The adapter trades it for the
Page's own token each time it publishes, because Meta asks for a Page token to post to a Page.

Rules:

- Encrypt with `seal(JSON.stringify(bundle))`; write `ciphertext`, `iv`, `authTag`,
  `keyVersion` into `social_credentials`.
- Read with `open()` then `JSON.parse`. A decryption failure means a wrong or rotated key:
  mark the account `reconnect_needed` and log the account id only — never the value.
- Never return a token from any route. `listConnections()` deliberately does not select
  `social_credentials`; keep it that way.
- `social_accounts.token_expires_at` mirrors `expiresAt` so the UI can show "Expiring"
  without decrypting anything.

## 3. Start: create the state row

`GET /v1/workspaces/:workspaceId/connections/:platform/start`

1. `requireWorkspaceAccess(request, 'connection:manage')`.
2. Reject a platform that is not in `VISIBLE_PLATFORM_KEYS`, is not `live`, or is missing
   env keys — with the same public message the UI shows.
3. `state = randomToken(32)`; if the provider uses PKCE (X, TikTok, Google), create
   `codeVerifier = randomToken(48)` and derive the S256 challenge.
4. Insert `oauth_states` with `expires_at = now + 10 minutes` and `redirect_to` (a safe
   in-app path the user came from; validate it is a relative path).
5. Redirect (302) to the provider's authorize URL.

Only one use per state: the callback marks `consumed_at` inside the same transaction that
creates the account, so a replay fails.

## 4. Callback: exchange and store

`GET /v1/oauth/:platform/callback?code&state` (also handle `?error=access_denied`)

1. Look up the state row by `state`. Fail unless: it exists, `consumed_at IS NULL`,
   `expires_at > now()`, and `platform` matches the route. Compare with
   `constantTimeEquals`.
2. Exchange `code` (+ `code_verifier` when PKCE) at the provider's token endpoint with the
   client id/secret from env. Always send the exact `redirect_uri` you used in step 3.
3. Fetch the identity the account represents — this differs per platform and is documented
   in each platform file (Facebook Page, Instagram professional account, Threads user,
   LinkedIn member, YouTube channel, TikTok open id, Pinterest user, X user).
4. Upsert `social_accounts` on `(workspace_id, platform, external_id)`:
   `display_name`, `avatar_url`, `scopes`, `token_expires_at`, `status = 'connected'`.
5. `seal()` the bundle → upsert `social_credentials`.
6. Mark the state consumed, then redirect the browser to `WEB_ORIGIN + redirect_to` with a
   short result flag (`?connected=<platform>` or `?connect=failed&reason=<code>`). Never put
   a token, code or raw provider error in the URL.
7. `recordAudit({ action: 'connection.connect', targetType: 'social_account', targetId })`.

Reason codes the web app understands: `denied`, `expired`, `no_accounts`, `not_configured`,
`provider_error`. The return origin is the first entry of `WEB_ORIGIN`.

Callback failures must be user-safe: "We could not finish connecting Instagram. Please try
again." Log the provider error code, not the body (bodies can echo secrets).

## 5. Refresh

A single helper used by the publishing engine before every call:

```ts
// api/src/services/tokens.ts (to build)
async function accessTokenFor(accountId: string): Promise<string>
```

- Open the bundle. If `expiresAt` is null or more than ~5 minutes away, return the token.
- Otherwise call the adapter's `refreshToken(bundle)`.
- On success: seal the new bundle, update `social_accounts.token_expires_at`,
  `status = 'connected'`.
- On a `invalid_grant` / revoked error: `status = 'reconnect_needed'`, clear the credential
  row's content, and surface "Reconnect needed" in Connections and Home. Never retry a
  revoked token in a loop.
- Refreshing is serialised per account (advisory lock or a row update with a
  `WHERE token_expires_at = <old value>` guard) so two jobs cannot race a rotation.

Providers with a fixed lifetime and no refresh token (LinkedIn member tokens: 60 days) get
`status = 'expiring'` when under 7 days remain, and the UI prompts a reconnect.

Both Meta platforms have a re-issuable token: `refreshInstagramToken(accountId)` and
`refreshFacebookToken(accountId)` in `api/src/services/oauth.ts`. Each posts to
`graph.facebook.com/v27.0/<client_business_id>/system_user_access_tokens` with the app access
token and `fetch_only=true`, then stores the returned Business Integration System User token
for its own platform. They return `{ expiresAt }` (null when the new token does not expire) or
`null` — marking the account `reconnect_needed` — when the client removed our app from their
business portfolio, the stored row belongs to the other platform, or it predates the current
flow (a Page token, or the retired Instagram Login token). They are separate functions on
purpose: one platform's change must not reach the other's tokens.

## 6. Disconnect

`DELETE /v1/workspaces/:workspaceId/connections/:accountId` already exists and deletes the
row. Add, before the delete, the adapter's `revoke(bundle)` call:

- Meta (Facebook/Instagram/Threads): `DELETE /me/permissions` with the user token.
- LinkedIn: revoke endpoint (`/oauth/v2/revoke`).
- Google/YouTube: `https://oauth2.googleapis.com/revoke?token=…`.
- TikTok: `POST /v2/oauth/revoke/`.
- Pinterest: no revoke endpoint — dropping the token is enough.
- X: `POST /2/oauth2/revoke`.

Revocation failures must not block the local delete; log and continue. Deleting a
`social_accounts` row cascades to its credentials, its variants (`social_account_id` set
null on `post_variants`), account-group memberships and publish jobs.

## 7. Provider data-deletion callbacks

Meta, TikTok and X expect a way to delete a user's data when *they* ask, not when we do.

1. Add `DELETE /v1/webhooks/<platform>/data-deletion` (signed request, see the platform file).
2. Verify the signature with the app secret; reject unsigned calls.
3. Delete that external id's accounts, credentials and variants; keep audit rows.
4. Return the provider's expected confirmation payload and a status URL if required.
5. Reuse `webhook_events(provider, event_id)` for idempotency — the unique index already
   prevents double processing.

## 8. Security rules that must not be relaxed

- OAuth state is single-use and expires in 10 minutes.
- Use PKCE wherever the provider supports it (X, TikTok, Google).
- All callbacks are on `API_PUBLIC_URL`, never on the marketing site.
- CORS stays an explicit origin allowlist (`WEB_ORIGIN`), never `*`.
- Logs redact `token`, `accessToken`, `refreshToken`, `code`, `codeVerifier`, `secret`
  (see the `redact` paths in `api/src/app.ts`) — do not add a log line that defeats it.
- Every query is scoped by `workspace_id`; the callback looks the workspace up from the
  state row, never from the query string.
- Rate-limit the start and callback routes per user.
