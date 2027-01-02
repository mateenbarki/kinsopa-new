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
| Post-type rules | `shared/src/postRules.ts` | Which platform takes which post type, the media rule that applies, caption/hashtag limits, `checkTarget` — the same answer in the composer and the API |
| Token access | `api/src/services/tokens.ts` | Reads and decrypts a bundle, refreshes it under a per-account advisory lock, flags `reconnect_needed` |
| Media pipeline | `api/src/media/` (`probe.ts`, `storage.ts`, `sign.ts`), `api/src/services/media.ts`, `api/src/routes/media.ts` | Signed upload, file checks, private R2 storage. Conversion: `web/src/lib/media/`, in the browser only |
| Publish engine | `api/src/publish/engine.ts`, `api/src/publish/worker.ts`, `api/src/routes/publish.ts` | Targets, variants, jobs, attempts, retries with backoff, idempotency, cancel, in-process scheduler and provider polling |
| Platform adapters | `api/src/publish/adapters/{facebook,instagram,tiktok}.ts` | One `publish()` / `checkStatus()` per live platform |
| Queue | `api/src/jobs/queue.ts` | pg-boss bootstrap (optional; the in-process worker is what runs jobs) |
| Webhooks | `api/src/routes/webhooks.ts` | Clerk webhook only (svix signature, idempotent via `webhook_events`) |
| Database | `api/src/db/schema.ts` | `social_accounts`, `social_credentials`, `oauth_states`, `account_groups`, `posts`, `post_variants`, `post_media`, `media_assets`, `media_renders`, `temp_uploads`, `publish_jobs`, `publish_attempts`, `usage_records`, `webhook_events` |
| Composer UI | `web/src/pages/app/CreatePostPage.tsx`, `ComposePage.tsx`, `web/src/components/composer/*` | Post-type picker, account selector, media drop zone with crop/pad, main and per-platform captions, previews, schedule |
| Posts UI | `web/src/pages/app/PostsPage.tsx` | All / Scheduled / Posted / Drafts, per-target status, retry, cancel, edit |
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
| Publishing adapters | **Built for Facebook, Instagram and TikTok** (`api/src/publish/adapters/`). No adapter exists for Threads, LinkedIn, YouTube or Pinterest |
| Media relay (upload, checks, signed URLs, cleanup) | **Built** — multipart upload, file checks, conversion in the browser, TikTok photo relay, retention and optional cleanup |
| Publishing engine (jobs, retries, statuses, polling, cancel) | **Built** — per-target variants, one job per variant, backoff, idempotency keys, in-process worker |
| Scheduling | **Built in the engine** (a future `scheduledAt` queues the job and the worker picks it up when due) — no calendar view; see `scheduling.md` |
| Billing (Polar) | Built, not yet exercised against Polar |
| X (Twitter) | **Deliberately hidden from the UI.** Config kept for later; see `platforms/x.md` |

Facebook, Instagram and TikTok are `live: true`; the other platforms still answer **"coming soon"**
in the API and the UI. A live platform whose app credentials are missing answers
`not_configured`, and the Connections page names the missing variables to workspace owners
instead of offering a button that cannot work. A publish never pretends to succeed: without
credentials the target fails with the provider's reason, and a **sample (demo) account** fails
with "This is a sample account, so Kinsopa cannot publish to it."

### What can be published today, platform by post type

Generated from `shared/src/postRules.ts` + `platforms.ts` — the same numbers the composer and
the API enforce. A combination that is not listed is refused with a reason, not attempted.

| Platform | Text | Image post | Video post | Story | Caption | Hashtags | Posts / 24 h |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Facebook (Pages) | yes | 1–10 · JPEG/PNG (WebP converted) · 10 MB each | 1 · MP4/MOV · 4 GB · 1–14,400 s | 1 image (JPEG/PNG, 10 MB) or 1 video (MP4/MOV, 4 GB, 3–60 s) | 63,206 | 30 | no limit documented |
| Instagram | no | 1–20 · JPEG (PNG/WebP re-encoded) · 8 MB · ratio 0.8–1.91 | 1 · MP4/MOV · 300 MB · 3–900 s · ratio 0.01–1.91 | 1 JPEG (8 MB) or 1 video (100 MB, 3–60 s) | 2,200 | 30 | 50 (a carousel counts as one) |
| TikTok | no | 1–35 · JPEG/WebP (PNG converted) · 20 MB | 1 · MP4/MOV/WebM · 4 GB · 1–600 s (per-creator cap is often 180 s) | no | 2,200 video · 90 photo title | 20 (product choice; TikTok documents none) | ~15; unaudited apps post privately only |
| Threads, LinkedIn, YouTube, Pinterest | coming soon | coming soon | coming soon | coming soon | — | — | — |

Limits the platform itself enforces beyond this table (rate limits, review requirements,
per-account quotas) are in each `platforms/<name>.md`. Two places where the provider's own
documentation disagrees with itself, and what we do about it:

- **Instagram posts per 24 h.** Meta's content-publishing rate-limit section says 100;
  `media_publish`, the carousel limitations and the `content_publishing_limit` response
  (`quota_total`) all say 50. We plan for **50** and let the provider's error surface if it
  is stricter.
- **Instagram carousel size.** The guide says up to 20 items; error code `2207028` says no
  more than 10. We allow 20, as the guide does, and the provider's error is shown per target
  if a given account is capped lower.

Not modelled yet, because they are provider-side rate limits rather than content rules:
Instagram's 400 containers per rolling 24 h, Facebook Reels' 30 API posts per 24 h, TikTok's
request-per-minute limits (creator info 20/min, post init 6/min, status 30/min), and the
`4800 × impressions` style Graph API call budgets.

### Media limits of the pipeline itself

- Uploads go straight to the media store in parts (`UPLOAD_PART_MB`, default 8 MB) and are
  capped by `MAX_UPLOAD_MB` (default 250).
- A file a platform accepts is published unchanged. Otherwise the browser converts it before the
  upload: [media-preparation.md](./media-preparation.md).
- The API never converts media. It checks every upload itself, without FFmpeg or ffprobe, and refuses to publish a file
  its platform would not take.
- HEIC/HEIF photos are opened by the browser, or by a decoder it loads for them, and become JPEG.
  Without it the upload fails with "HEIC images are not supported on this server yet —
  export it as JPEG." rather than a broken file.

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

Steps 1–6 are the OAuth layer (`oauth-and-tokens.md`), 7–14 the composer, media pipeline and
engine (`publishing-engine.md`, `media-relay.md`). All of it exists for Facebook, Instagram and
TikTok; a platform still marked coming soon has no OAuth config and no adapter.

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
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME` | The private R2 bucket that stores uploaded files. **Required for any upload or publish**; without them those routes answer `503 media_storage_unavailable`. There is no local disk store |
| `R2_ENDPOINT`, `R2_PUBLIC_URL` | Optional. `R2_ENDPOINT` overrides the S3 endpoint (default `https://<R2_ACCOUNT_ID>.r2.cloudflarestorage.com`); `R2_PUBLIC_URL` is unused for temporary media, which is private and only served through presigned links |
| `MEDIA_PUBLIC_BASE` | Public base for signed media links, e.g. `https://app.kinsopa.com/api`. Providers fetch media from it, so it must be reachable from the internet |
| `MEDIA_URL_SECRET` | Signs upload/download links. Falls back to `TOKEN_ENCRYPTION_KEY` |
| `MEDIA_TMP_DIR`, `MAX_UPLOAD_MB`, `UPLOAD_PART_MB`, `MEDIA_RETENTION_HOURS`, `MEDIA_CLEANUP_ENABLED` | Media pipeline: scratch space (never a store), size caps, part size, how long an unreferenced object is kept, and whether unneeded files are deleted automatically (off by default) |
| `WORKER_ENABLED` | The in-process worker (publish jobs, provider polling, media sweep). Default `1`. `0` runs the API without background work: posts are accepted and stay on "Waiting" |
| `WORKER_INTERVAL_MS` | Worker tick, default 2000 |
| `QUEUE_ENABLED` | `1` starts pg-boss in the API process (optional; the in-process worker runs the jobs) |
| `DEMO_SIGN_IN` | `1` in development only: the demo account on the sign-in page, with sample connections that cannot publish |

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
