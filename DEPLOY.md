# Deploying Kinsopa

Web: Cloudflare Workers static assets (`kinsopa.com`). API: Northflank (`api.kinsopa.com`).
Variable names and notes are in `.env.example`. Nothing here has been deployed yet.

## Database

Create a PostgreSQL 16 database (a Northflank add-on works) and keep its connection string.

## API (Northflank)

1. The API service is built with **Cloud Native Buildpacks** (`heroku/builder:26`, Northflank's
   default stack), not from a Dockerfile. A deployed container shows it on `/healthz`:
   `runtime.execPath` is under `/layers/heroku_nodejs/…`, `runtime.cwd` is `/workspace/api`, and
   `build.revision` is `unknown` because a buildpack build has no build argument. A buildpack image
   contains only the language runtime, so the system packages the API needs are declared in
   `project.toml` at the repository root, which Heroku's `.deb` Packages buildpack reads:
   `install = ["ffmpeg"]` provides both `ffmpeg` and `ffprobe`, and the launch environment puts
   them on `PATH` at `/layers/heroku_deb-packages/packages/usr/bin` (with the layer's libraries on
   `LD_LIBRARY_PATH`). `project.toml` must stay at the repository root — that is the only place the
   buildpack looks — and it is the whole reason a buildpack image can inspect media at all.
   `heroku/deb-packages` is in `heroku/builder:26`'s default order as an optional buildpack and
   detects on that table, so nothing else has to be configured. If the service's build settings pin
   a custom buildpack list instead, `heroku/deb-packages` has to be in it for the table to be read.
   `api/Dockerfile` is a complete alternative image (build context `/`, `BUILD_REVISION`
   stamping, `ffmpeg` installed and both binaries asserted in the runtime stage): switching the
   service's build type to Dockerfile with path `api/Dockerfile` and context `/` also works, and
   then `build.revision` identifies the commit. Use one or the other; if the service builds from the
   Dockerfile, `project.toml` is simply unused.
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
   `MEDIA_TMP_DIR` (default `/tmp/kinsopa-media`) is scratch space for `ffprobe`/`ffmpeg` only and
   is emptied after each use.
   The two build types get the binaries differently, and both end up on `PATH`. A buildpack build
   installs them from `project.toml` (`install = ["ffmpeg"]`) into
   `/layers/heroku_deb-packages/packages/usr/bin`. `api/Dockerfile`'s runtime stage installs
   `ffmpeg`, which provides both `/usr/bin/ffmpeg` and `/usr/bin/ffprobe`, and fails the build
   unless `command -v ffmpeg` and `command -v ffprobe` both succeed there. The API resolves each
   binary to an absolute path
   (falling back to `/usr/bin`, `/usr/local/bin`, `/bin`, … when `PATH` does not resolve it),
   checks both at startup, logs `media tools ready` with both paths and versions — or an error
   naming the missing binary and the `PATH` the process got — and reports the same result under
   `mediaTools` on `GET /healthz`. `path: null` means the binary is not in the image at all;
   `available: false` with a path means it is there but will not run, and `error` names why
   (`ENOENT` for a missing shared library or interpreter, `EACCES` for a file that is not
   executable). The build checks both binaries twice: once after `apk add`, and again after
   `USER kinsopa`, so an image whose binaries only work for root fails the build instead of
   deploying.
   Browser uploads use `PUT /v1/media/part` on the API origin, so CORS allows `PUT` with
   `content-type` and `authorization` from the origins in `WEB_ORIGIN`. Wildcards in `WEB_ORIGIN`
   are ignored. An `AccessDenied` from R2 is still an R2 authorization problem and is not changed
   by CORS or ffmpeg; use the upload logs and `POST /v1/admin/diagnostics/r2` to diagnose it.
4. Before each release, run as a one-off job from the same image:
   `node dist/db/migrate.js && node dist/db/seed.js`

   The API also applies pending migrations itself at startup (`AUTO_MIGRATE`, default `1`,
   serialized with a PostgreSQL advisory lock), so a release whose one-off job was skipped can no
   longer serve queries against a schema that is behind — which is what produced the
   `column "scheduled_at" does not exist` failures on `GET /v1/workspaces/:id/posts`. Set
   `AUTO_MIGRATE=0` if the release pipeline owns migrations and the API must never touch the
   schema. Migrations are additive and tracked in `api/drizzle/meta`, so running them twice is a
   no-op.

### Verifying the media binaries in the deployed image

A missing `ffprobe` never stops the API from booting: the service answers `/healthz`, and only the
first upload fails, with `ffprobe is not installed`. Two different things have to be checked, and
they are not interchangeable.

**The locally built image** — proves the Dockerfile and the application agree:

```sh
docker build -f api/Dockerfile -t kinsopa-api:local .
sh api/scripts/verify-image-media-tools.sh kinsopa-api:local
```

The script runs `command -v ffmpeg`/`command -v ffprobe`, `ffmpeg -version`/`ffprobe -version`,
and the API's own startup check inside the image as the image's user — including once with a
`PATH` that does not contain `/usr/bin`. CI runs the same two commands in
`.github/workflows/api-image.yml`. This says nothing about what Northflank is running, and it does
not exercise the buildpack build.

**The buildpack build** — proves `project.toml` and the platform agree:

```sh
docker run --rm -v /var/run/docker.sock:/var/run/docker.sock \
  -v "$PWD:/workspace" -w /workspace buildpacksio/pack:latest \
  build kinsopa-api:cnb --builder heroku/builder:26 --trust-builder
docker run --rm --entrypoint /cnb/lifecycle/launcher kinsopa-api:cnb \
  /bin/sh -c 'command -v ffprobe && ffprobe -version | head -1'
```

The `--entrypoint /cnb/lifecycle/launcher` is what makes this a real check: a CNB applies a layer's
`PATH` and `LD_LIBRARY_PATH` at launch, not in the image's own environment, so
`docker run --entrypoint sh … -c 'ffprobe -version'` reports "not found" on an image that has the
binary. The launcher is the environment the service actually starts in.

**The deployed container** — the only evidence that production works:

1. `GET https://api.kinsopa.com/healthz` must show `mediaTools.ffmpeg` and `mediaTools.ffprobe` as
   `{"available": true, "version": "…", "path": "/usr/bin/ffmpeg", "error": null}`, and
   `runtime.execPath` / `runtime.path` as the Node binary and `PATH` that container actually got.
2. The container's start log must contain `media tools ready` with both paths and versions. The
   error line, if any, names the missing binary, the `PATH` the process was given and
   `process.execPath`.
3. `build.revision` on `/healthz` identifies a Dockerfile-built image; `unknown` is normal on a
   buildpack build, which has no build argument. `runtime.execPath` tells the two apart —
   `/layers/heroku_nodejs/…` is the buildpack build, `/usr/local/bin/node` is `api/Dockerfile` — and
   `mediaTools.*.path` then names where the binary was found
   (`/layers/heroku_deb-packages/packages/usr/bin/ffprobe` on a buildpack build,
   `/usr/bin/ffprobe` in the Docker image). A revision older than the commit that added the
   binaries means the deploy did not pick up the new image — rebuild and redeploy the API service.
4. An upload that then fails with `ffprobe is not installed` while `/healthz` reports it available
   is a different fault: the code path resolved a path the process cannot execute. The upload log
   then has `media.ffprobe_unavailable` with the command that was spawned (`command`, and whether
   it was `resolved` to an absolute path), the `code` and `syscall` of the failure, `execPath` and
   the `PATH`. A bare `command` means the lookup found nothing; an absolute one means the file is
   there but `execFile` could not start it.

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
5. If the callback logs `[oauth] connect failed` with `step: 'token exchange'`, TikTok rejected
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
pnpm test                                  # needs DATABASE_URL, migrated
```

The API reads the process environment only; it does not load `.env` files.
