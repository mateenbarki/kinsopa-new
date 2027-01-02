# Deploying Kinsopa

Web: Cloudflare Workers static assets (`kinsopa.com`). API: Northflank (`api.kinsopa.com`).
Variable names and notes are in `.env.example`. Nothing here has been deployed yet.

## Database

Create a PostgreSQL 16 database (a Northflank add-on works) and keep its connection string.

## API (Northflank)

1. Build from this repository with Dockerfile `api/Dockerfile` and build context `/` — the
   repository root, not `api/`. The Dockerfile copies `shared/` and `api/` and installs the
   workspace from the root lockfile, so an `api/` context cannot build it. Build argument
   `BUILD_REVISION=$(git rev-parse --short HEAD)` stamps the image; the API reports it on
   `/healthz`, which is how a deployed container is matched to a commit.
2. Port 8787, health check `GET /healthz`.
3. Runtime variables: `DATABASE_URL`, `WEB_ORIGIN=https://kinsopa.com` (comma-separated list of
   every browser origin the web app is served from, e.g. `https://kinsopa.com,https://www.kinsopa.com`;
   it is the API's CORS allowlist and Clerk's authorized-parties list, and the first entry is also
   used for invitation links and for returning the browser after a social account is connected),
   `API_PUBLIC_URL=https://api.kinsopa.com`, `CLERK_SECRET_KEY`,
   `CLERK_WEBHOOK_SECRET`, `TOKEN_ENCRYPTION_KEY`, optionally `CLERK_JWT_KEY`, and the four
   media-storage values `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`,
   `R2_BUCKET_NAME` — without them publishing media has no store and every upload and publish
   fails with `503 media_storage_unavailable`. Optionally `R2_ENDPOINT` (defaults to
   `https://<R2_ACCOUNT_ID>.r2.cloudflarestorage.com`) and `R2_PUBLIC_URL` (unused for temporary
   media, which is private). See `docs/integrations/r2-media-storage.md`.
   **No writable data volume is needed**: the API never creates `/data`. Media lives in R2;
   `MEDIA_TMP_DIR` (default `/tmp/kinsopa-media`) is scratch space only and
   is emptied after each use.
   **The API needs neither FFmpeg nor ffprobe.** It reads uploads itself and never converts media;
   the user's browser does. The production image (`api/Dockerfile`, runtime stage) contains neither,
   and its build fails if one of them gets in.
   Browser uploads use `PUT /v1/media/part` on the API origin, so CORS allows `PUT` with
   `content-type` and `authorization` from the origins in `WEB_ORIGIN`. Wildcards in `WEB_ORIGIN`
   are ignored. An `AccessDenied` from R2 is still an R2 authorization problem and is not changed
   by CORS; use the upload logs and `POST /v1/admin/diagnostics/r2` to diagnose it.
4. Before each release, run as a one-off job from the same image:
   `node dist/db/migrate.js && node dist/db/seed.js`

   The API also applies pending migrations itself at startup (`AUTO_MIGRATE`, default `1`,
   serialized with a PostgreSQL advisory lock), so a release whose one-off job was skipped can no
   longer serve queries against a schema that is behind — which is what produced the
   `column "scheduled_at" does not exist` failures on `GET /v1/workspaces/:id/posts`. Set
   `AUTO_MIGRATE=0` if the release pipeline owns migrations and the API must never touch the
   schema. Migrations are additive and tracked in `api/drizzle/meta`, so running them twice is a
   no-op.

### The publishing worker

Posts are sent by a worker inside the API process; there is no second service to deploy. It is on
unless `WORKER_ENABLED=0`. With `0` every publish request is still answered with `202` and the post
then stays on "Waiting", so do not set it on the only API instance. `QUEUE_ENABLED` has nothing to do
with publishing.

**Before switching on a worker that was off**, look at what is waiting: it sends every due job at
once, oldest first, including posts that people have since published by hand.

```sql
select j.id, j.post_id, a.platform, a.display_name, j.status, j.attempts, j.next_run_at, j.created_at
  from publish_jobs j join social_accounts a on a.id = j.social_account_id
 where j.status in ('queued', 'running')
 order by j.next_run_at;
```

Cancel a post that should not go out any more in the app (or `POST …/posts/:postId/cancel`) before
the deploy. Nothing has to be queued again.

To check a deployed worker:

1. `GET /healthz` → `worker`: `enabled` and `started` are `true`, and `lastSuccessfulTick` is a few
   seconds old. It can be older while `activeJobs` is above 0, because a large upload is one tick.
   `lastError` stays after the worker recovered; compare its `at` with `lastSuccessfulTick`.
2. In the log: `publish.worker_started` at startup, then `publish.worker_tick` once a minute while
   idle. `publish.worker_disabled` means the variable is `0`.
3. One post is one `jobId`: `publish.job_claimed`, `job_started`, `adapter_started`,
   `adapter_response`, then `job_completed`, `job_processing` (the platform is still working and is
   asked again every 20 seconds) or `job_failed` with `reason` and `willRetry`.

Jobs run one after the other. One whose process died is settled after an hour: back into the queue
if nothing had been sent, otherwise "Needs a look", because sending it again could post it twice.

### Automatic media cleanup

Automatic deletion of uploaded files is **off** until `MEDIA_CLEANUP_ENABLED=1`. Until then files
of published posts stay in R2. To switch it on:

1. Deploy with the variable unset. Put your Clerk user id in `ADMIN_USER_IDS`.
2. Read `GET https://api.kinsopa.com/v1/admin/media-cleanup`. It changes nothing and lists how many
   files would be removed, how large they are, why, and the 100 oldest by storage key. The worker
   logs the same totals every half hour as `media cleanup is off; this is what it would remove`.
   From the browser console of the signed-in web app:

   ```js
   await fetch('https://api.kinsopa.com/v1/admin/media-cleanup', {
     headers: { authorization: `Bearer ${await window.Clerk.session.getToken()}` },
   }).then((response) => response.json());
   ```

3. Check a few of the listed keys against their posts. Only then set `MEDIA_CLEANUP_ENABLED=1`.
   The first sweep follows at the restart and removes at most 50 files; the next ones run every
   half hour. Set it back to `0` to stop.

The privacy and data-deletion pages say that files no post needs become eligible for automatic
deletion. That is only carried out once this is on.

### Verifying the deployed image

**The locally built image**: the script fails if it finds a media tool or an FFmpeg library, and lets
the built API read a few pictures and videos. CI runs the same in `.github/workflows/api-image.yml`.
It says nothing about what Northflank is running.

```sh
docker build -f api/Dockerfile -t kinsopa-api:local .
sh api/scripts/verify-image-media-tools.sh kinsopa-api:local
```

**The deployed container**, which is the only evidence that production works:

1. `GET https://api.kinsopa.com/healthz`: `build.revision` identifies the image. `unknown` means it
   was built without `--build-arg BUILD_REVISION=…`; a revision older than the commit you released
   means the deploy did not pick up the new image, so rebuild and redeploy the API service on
   Northflank with Dockerfile `api/Dockerfile` and context `/`. A `mediaTools` field means the same: only images
   from before ffprobe was removed have it.
2. Upload one picture and one video through the app.

## Billing (Polar)

1. In Polar (start in sandbox) create four recurring products: Creator $35/month and
   $350/year, Agency $99/month and $990/year. No trial.
2. Create an access token with checkout, customer session and subscription write scopes.
3. Add a webhook to `https://api.kinsopa.com/v1/webhooks/polar` for all `subscription.*` events.
4. Set on the API: `POLAR_ACCESS_TOKEN`, `POLAR_WEBHOOK_SECRET`, `POLAR_SERVER`
   (`sandbox` or `production`), `POLAR_PRODUCT_CREATOR_MONTHLY`, `POLAR_PRODUCT_CREATOR_YEARLY`,
   `POLAR_PRODUCT_AGENCY_MONTHLY`, `POLAR_PRODUCT_AGENCY_YEARLY`.

Free access for testers and platform reviewers (they sign up first), run on the API service:

```sh
pnpm --filter @kinsopa/api complimentary grant someone@example.com   # or: revoke
```

In the production image: `node dist/scripts/access.js grant someone@example.com`.

## Social accounts (Facebook, Instagram, TikTok)

Facebook and Instagram are **two Facebook Login for Business configurations in the same Meta
app**, each with a System-user access token: Facebook asks for a Facebook Page asset, Instagram
(Unified Login) asks for an Instagram account. Neither reads the other's configuration.

1. developers.facebook.com → your app → **Facebook Login for Business → Configurations →
   + Create configuration**: token type **System-user access token**, asset **Facebook Page**,
   permissions `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`, **Redirect
   URL** `https://api.kinsopa.com/v1/oauth/facebook/callback`. Copy its `config_id` — that is
   `FACEBOOK_LOGIN_CONFIG_ID`. Then **Use cases → Manage messaging & content on Instagram →
   Customize → API setup with Unified login**: create a configuration with `instagram_basic`
   and `instagram_content_publish`, set its **Redirect URL** to
   `https://api.kinsopa.com/v1/oauth/instagram/callback`, and copy its `config_id` —
   `INSTAGRAM_LOGIN_CONFIG_ID`. Do not edit an existing Instagram configuration to add Page
   assets: it loses Instagram compatibility.
2. Set on the API: `FACEBOOK_APP_ID`, `FACEBOOK_APP_SECRET`, `FACEBOOK_LOGIN_CONFIG_ID`,
   `INSTAGRAM_APP_ID`, `INSTAGRAM_APP_SECRET` (the same Meta app id/secret — not the Instagram
   product's "Instagram App ID"), `INSTAGRAM_LOGIN_CONFIG_ID` and `TOKEN_ENCRYPTION_KEY`
   (32 bytes, base64 or 64 hex). Without the token key no account can be stored; without a
   platform's keys that platform shows "Not available" on Connections, with the missing
   variable names shown to workspace owners.
3. Permissions to submit for App Review (Advanced Access): `instagram_basic`,
   `instagram_content_publish`, and `pages_show_list`, `pages_read_engagement`,
   `pages_manage_posts` (the last three also need Business Verification).
4. Only app roles authorize while the Meta app is in Development mode; App Review and Live
   mode are what open it to other people.
5. If the callback logs `[oauth] connect failed` with `step: 'token exchange'`, Meta rejected
   the code: the usual causes are `INSTAGRAM_APP_SECRET` holding the Instagram product's
   secret instead of the Meta app secret (`code 101`), and a configuration whose **Redirect
   URL** differs from `API_PUBLIC_URL`'s callback. A failure with `step: 'account lookup'`
   means the token was issued but the account lookup was refused — for Instagram check
   `/me/assigned_instagram_accounts` and the `instagram_basic` permission; for Facebook check
   `/me/assigned_pages` and that the client assigned a Page to the system user in their
   business portfolio (an empty list is a sharing problem, not a token problem).

### TikTok

TikTok is a separate developer app with its own Login Kit OAuth flow (PKCE). It shares nothing
with the Meta app above: its own credentials, authorize host and token endpoint.

1. developers.tiktok.com → **Manage apps → Connect an app**. Add the **Login Kit** product, and
   **Content Posting API** when publishing is switched on.
2. Register the redirect URI `https://api.kinsopa.com/v1/oauth/tiktok/callback` (plus
   `http://localhost:8787/v1/oauth/tiktok/callback` for local work) and the scopes
   `user.info.basic`, `video.publish`, `video.upload`.
3. Set on the API: `TIKTOK_CLIENT_KEY` and `TIKTOK_CLIENT_SECRET` — TikTok's names for the app's
   client id and client secret. Until both are present TikTok shows "Not available" on
   Connections, with the missing variable names shown to workspace owners.
4. A TikTok access token lives 24 hours and the refresh token is **rotated on every refresh**, so
   the stored bundle keeps `refreshToken` and `refreshExpiresAt` and `refreshTikTokToken()` must
   persist the new pair. A refresh TikTok refuses marks the account `reconnect_needed`.
5. Photo posts need `api.kinsopa.com` verified with TikTok first: see
   `docs/integrations/platforms/tiktok.md`, section 6.
6. If the callback logs `[oauth] connect failed` with `step: 'token exchange'`, TikTok rejected
   the exchange: `provider.code` of `invalid_grant` means the code was already used or has
   expired, or the redirect URI differs from the registered one. A `code_verifier` mismatch
   reports the same way, so check that the state row survived and was claimed once.

## Web (Cloudflare)

Build variables: `VITE_CLERK_PUBLISHABLE_KEY`, `VITE_API_URL=https://api.kinsopa.com`.

`VITE_API_URL` is required in a production build. Without it the app falls back to a relative
`/api`, which the Worker answers with `index.html` (the single-page-application fallback), so the
app would receive HTML where it expects JSON. The API client now reports that as an error instead
of loading forever, but the build variable is still what makes the app work.

```sh
pnpm install --frozen-lockfile
pnpm --filter @kinsopa/shared build
pnpm --filter @kinsopa/web run deploy   # typecheck, vite build, prerender route heads, wrangler deploy
```

Attach `kinsopa.com` as a custom domain of the `kinsopa-web` Worker.

`pnpm --filter @kinsopa/web build` runs `scripts/prerender-meta.mjs` after `vite build`. It writes
`dist/pricing/index.html`, `dist/terms/index.html` and one copy per public route with that page's
title, description, canonical and social tags already in the HTML, because link previews and
crawlers read the served HTML before any JavaScript runs. The tags come from
`web/src/lib/seo-pages.json`, the same file the app uses at runtime: add a public page there, in
`web/public/sitemap.xml` and in the router, or its shared link will show the homepage metadata.

`web/wrangler.jsonc` sets `not_found_handling: single-page-application` and
`html_handling: auto-trailing-slash`, so a direct visit to any app route (`/pricing`, `/terms`,
`/app/home`) is served the right HTML instead of a 404. The FAQ is a section of the landing page,
not its own route.

### Canonical domain

`https://kinsopa.com` is the only address that should be indexed. `www.kinsopa.com` and the
`*.workers.dev` address must permanently redirect to it, at the edge:

1. In Cloudflare, add a Redirect Rule for the zone: requests where `host` equals
   `www.kinsopa.com` → dynamic redirect to `concat("https://kinsopa.com", http.request.uri.path)`
   with status 301.
2. For the Worker, disable the `workers.dev` route (Settings → Domains & Routes) once the custom
   domain is attached, so the temporary hostname stops serving a second copy of the site.
3. Canonical links, Open Graph URLs and the sitemap all use `https://kinsopa.com`, so the copies
   are not duplicates even before the redirects are in place.

## Clerk

1. Create the application and add `kinsopa.com` as its production domain.
2. Add `https://www.kinsopa.com` and any other origin the site is served from (including the
   `*.workers.dev` preview) as allowed origins while they are in use.
3. Add a webhook to `https://api.kinsopa.com/v1/webhooks/clerk` for `user.created`,
   `user.updated` and `user.deleted`; put its signing secret in `CLERK_WEBHOOK_SECRET`.
4. `WEB_ORIGIN` on the API must list every origin the web app is served from, comma separated.
   It is both the CORS allowlist and Clerk's authorized-parties list, so an origin missing there
   makes every request come back `401` — the API logs the rejection reason as
   `[auth] session token rejected: …`.

## Local development

```sh
pnpm install
export DATABASE_URL=postgres://user:password@localhost:5432/kinsopa
pnpm db:migrate && pnpm db:seed
pnpm dev                                   # web :3000, API :8787
pnpm test                                  # needs DATABASE_URL; creates and migrates <database>_test
```

The API reads the process environment only; it does not load `.env` files.
