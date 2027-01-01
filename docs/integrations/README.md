# Kinsopa integrations — how the app works and how to connect each platform

This folder is the operating manual for everything that touches an outside service:
social accounts, publishing, media, scheduling and provider webhooks.

It has two jobs:

1. Tell you **what the app does today**, exactly, with file names.
2. Tell you **what to build and configure** for each platform, step by step, including the
   developer-account work you have to do on the provider's own site.

Read this file first. Every other file in the folder goes deeper.

---

## 1. Where the code lives

| Area | Path | What it owns |
| --- | --- | --- |
| Platform capabilities | `shared/src/platforms.ts` | One config for every platform: limits, scopes, permissions, media rules, env keys, `live` flag |
| Validation | `shared/src/schemas.ts` | `validateVariantText`, `validateVariantContent` — used by the composer **and** the API |
| Public capability API | `api/src/routes/public.ts` | `GET /v1/platforms`, `GET /v1/platforms/:platform` |
| Connections API | `api/src/routes/connections.ts` | List accounts, disconnect, account groups, start a connection |
| OAuth connect | `api/src/routes/oauth.ts`, `api/src/services/oauth.ts` | Provider callback, token exchange, account + credential storage, Instagram token re-issue (Facebook Login for Pages; Instagram API with Unified Login) |
| Connections service | `api/src/services/connections.ts` | DB reads/writes for `social_accounts`, never touches tokens |
| Token encryption | `api/src/lib/crypto.ts` | AES-256-GCM `seal` / `open`, `randomToken`, `constantTimeEquals` |
| Queue | `api/src/jobs/queue.ts` | pg-boss bootstrap (no job types registered yet) |
| Webhooks | `api/src/routes/webhooks.ts` | Clerk webhook only (svix signature, idempotent via `webhook_events`) |
| Database | `api/src/db/schema.ts` | `social_accounts`, `social_credentials`, `oauth_states`, `account_groups`, `posts`, `post_variants`, `temp_uploads`, `publish_jobs`, `publish_attempts`, `usage_records`, `webhook_events` |
| Composer UI | `web/src/pages/app/ComposePage.tsx` | Account chips, per-account tabs, live checks, preview |
| Connections UI | `web/src/pages/app/ConnectionsPage.tsx` | "X of Y accounts", per-platform cards |
| Preview renderer | `web/src/components/preview/PostPreview.tsx` | One approximate preview per platform |

## 2. Current state — read this before planning work

| Piece | Status |
| --- | --- |
| Capability config for 8 platforms | **Built** (`shared/src/platforms.ts`) |
| Per-platform validation (text, hashtags, media, duration, aspect) | **Built**, shared by UI and API |
| Composer with per-account variants, drafts, previews | **Built** |
| Connections list / disconnect / account groups | **Built** (database only) |
| OAuth connect flow (authorize → callback → store tokens) | **Built for Facebook and Instagram**: Facebook through Facebook Login (Pages), Instagram through the Instagram API with Unified Login — the client logs in with Instagram, picks a business portfolio and the account to share, and needs no Facebook Page. Other platforms have no provider code yet |
| Publishing adapters (one per platform) | **Not built** — no adapter files exist yet |
| Media relay (upload, probe, signed URLs, cleanup) | **Not built** — table and env vars exist |
| Publishing engine (jobs, retries, statuses) | **Not built** — tables and status enums exist |
| Scheduling / calendar | **Not built** — see `scheduling.md` |
| Billing (Polar) | Built, not yet exercised against Polar |
| X (Twitter) | **Deliberately hidden from the UI.** Config kept for later; see `platforms/x.md` |

Facebook and Instagram are `live: true`; the other platforms still answer **"coming soon"**
in the API and the UI. A live platform whose app credentials are missing answers
`not_configured`, and the Connections page names the missing variables to workspace owners
instead of offering a button that cannot work. Nothing can be published yet, and no code
pretends otherwise: a platform without credentials or approval shows "Not available" with the
reason — never a fake success.

## 3. How availability is decided

`platformAvailability()` in `shared/src/platforms.ts` is the single answer to "can this
platform be used right now?":

- `live === false` → `coming_soon` (`"<Platform> is coming soon."`)
- any of the platform's `envKeys` missing → `not_configured` (same public message; the
  missing **names** are returned for admins, never the values)
- otherwise → `available`

The public API (`GET /v1/platforms`) returns only the platforms in
`VISIBLE_PLATFORM_KEYS`. X is excluded there and from `PLATFORM_DISPLAY_ORDER`, so no list,
grid, filter, chip or FAQ answer can render it. To bring X back later, remove it from
`HIDDEN_PLATFORM_KEYS` and add it back to `PLATFORM_DISPLAY_ORDER`.

## 4. The end-to-end flow a real integration follows

```
1. User clicks Connect on a platform card
2. API creates a single-use oauth_states row (state, PKCE verifier, workspace, user, expiry)
3. Browser goes to the provider's authorize URL with our scopes
4. Provider redirects to https://api.kinsopa.com/v1/oauth/<platform>/callback?code&state
5. API verifies state (unused, unexpired, matches platform), exchanges the code for tokens
6. API encrypts the token bundle with AES-256-GCM → social_credentials
   and writes the account (external id, name, avatar, scopes, expiry) → social_accounts
7. User composes: one Original variant + one variant per selected account
8. Shared validation rejects anything the platform would reject (chars, media, duration…)
9. Publish now → one publish_jobs row per account, unique idempotency key per variant
10. Worker claims a job, opens the token, calls the adapter's publish()
11. Adapter returns published / processing / failed / needs_review + provider ids
12. Async providers (Instagram, Threads, TikTok, YouTube) are polled until final
13. Post status is derived from the variant statuses (derivePostStatus)
14. Temporary media is deleted; only text, metadata, statuses and live links remain
```

Steps 1–6 are the missing OAuth layer, 9–12 the missing engine. Both are specified in
`oauth-and-tokens.md` and `publishing-engine.md`.

## 5. Environment variables

Set in `/run/base44/app.env` (production: your host's secret store). Missing keys never
crash the API — they only keep that platform `not_configured`.

| Variable | Purpose |
| --- | --- |
| `TOKEN_ENCRYPTION_KEY` | 32 bytes, base64 or 64 hex chars (`openssl rand -base64 32`). **Required before any token can be stored.** |
| `TOKEN_ENCRYPTION_KEY_VERSION` | Integer, default `1`. Bump when you rotate the key. |
| `FACEBOOK_APP_ID`, `FACEBOOK_APP_SECRET` | Facebook Pages |
| `FACEBOOK_LOGIN_CONFIG_ID` | `config_id` of the **Facebook Pages** configuration (System-user access token, Facebook Page asset) in App Dashboard → Facebook Login for Business → Configurations. A second configuration in the same Meta app; the Instagram one is separate |
| `INSTAGRAM_APP_ID`, `INSTAGRAM_APP_SECRET` | The **Meta app ID / app secret** used by the Instagram integration (same app as Facebook). Not the Instagram product's "Instagram App ID" |
| `INSTAGRAM_LOGIN_CONFIG_ID` | `config_id` of the Instagram configuration in App Dashboard → Instagram → API setup with Unified login |
| `THREADS_APP_ID`, `THREADS_APP_SECRET` | Threads |
| `LINKEDIN_CLIENT_ID`, `LINKEDIN_CLIENT_SECRET` | LinkedIn |
| `YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET` | YouTube (Google Cloud OAuth client) |
| `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET` | TikTok |
| `PINTEREST_CLIENT_ID`, `PINTEREST_CLIENT_SECRET` | Pinterest |
| `X_CLIENT_ID`, `X_CLIENT_SECRET` | X — kept for later, unused while hidden |
| `API_PUBLIC_URL` | Public API origin, e.g. `https://api.kinsopa.com`. OAuth callbacks are built from it. |
| `WEB_ORIGIN` | Comma-separated allowed browser origins (never a wildcard) |
| `MEDIA_TMP_DIR`, `MAX_UPLOAD_MB`, `MIN_FREE_DISK_MB` | Media relay |
| `QUEUE_ENABLED` | `1` starts pg-boss in the API process |
| `DEMO_SIGN_IN` | `1` in development only: the demo account on the sign-in page |

## 6. Docs map

| File | Covers |
| --- | --- |
| `oauth-and-tokens.md` | State table, PKCE, callbacks, token storage, refresh, disconnect, data deletion |
| `publishing-engine.md` | Adapter contract, jobs, idempotency, retries, statuses, progress UI |
| `media-relay.md` | Upload, probing, signed URLs, cleanup, per-platform conversion |
| `scheduling.md` | Everything needed to ship scheduling: schema, queue, calendar UI, tests |
| `platforms/facebook.md` | Facebook Pages |
| `platforms/instagram.md` | Instagram Business/Creator accounts via Unified Login (Instagram sign-in, no Facebook Page) |
| `platforms/threads.md` | Threads |
| `platforms/linkedin.md` | LinkedIn profiles (Pages later) |
| `platforms/youtube.md` | YouTube uploads |
| `platforms/tiktok.md` | TikTok Content Posting API |
| `platforms/pinterest.md` | Pinterest Pins |
| `platforms/x.md` | X — hidden today, integrate later |

## 7. Adding one platform: the code checklist

Do these in order; each step is small and independently testable.

1. **Config** — fill in the real numbers in `PLATFORM_CAPABILITIES[key]` in
   `shared/src/platforms.ts` (character limit, hashtags, media rules, scopes, permissions,
   approval text). The composer and the API both read this, so the UI updates for free.
2. **Developer app** — create it at the provider and put the credentials in the secret
   store. Use the platform's file for the exact clicks.
3. **OAuth routes** — `GET /v1/workspaces/:workspaceId/connections/:platform/start` and
   `GET /v1/oauth/:platform/callback`, following `oauth-and-tokens.md`. One shared helper,
   then a small per-platform config object (authorize URL, token URL, scopes, PKCE?).
4. **Adapter** — `api/src/adapters/<platform>.ts` exporting the interface from
   `publishing-engine.md` (`capabilities`, `validate`, `publish`, `getStatus`,
   `refreshToken`, `revoke`).
5. **Register it** — add the adapter to the registry map in
   `api/src/adapters/index.ts` and flip `live: true` in the capability config **only when
   the provider has approved the app**.
6. **Tests** — unit-test the adapter against recorded provider responses; add the platform
   to the tenant-isolation and validation tests.
7. **Docs** — update the platform file here with anything you learned (real error codes,
   quota numbers, review quirks).

## 8. Release checklist per platform

- [ ] Developer app created, correct app type, correct products/permissions added
- [ ] Redirect URI registered exactly: `${API_PUBLIC_URL}/v1/oauth/<platform>/callback`
- [ ] Credentials in the secret store, not in git
- [ ] `TOKEN_ENCRYPTION_KEY` set (and a rotation plan for `TOKEN_ENCRYPTION_KEY_VERSION`)
- [ ] App review / business verification approved by the provider
- [ ] Adapter unit tests green; a real post published to a test account and deleted there
- [ ] Rate limits and daily quotas respected (`postsPer24h` in the capability config)
- [ ] Token refresh verified (force an expired token in staging)
- [ ] Disconnect revokes at the provider, then deletes the row
- [ ] `live: true` only after all of the above
- [ ] Privacy policy, terms and the provider's data-deletion requirements satisfied
