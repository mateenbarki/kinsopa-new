# Cloudflare R2 media storage

Publishing media — the user's original upload and the per-shape renders providers download —
lives in one **private** R2 bucket. This page is the setup checklist and the reference for what
the code expects.

---

## 1. Bucket

| Setting | Value |
| --- | --- |
| Name | `kinsopa-media-temp` (any name; set it as `R2_BUCKET_NAME`) |
| Public access | **off** — no `r2.dev` URL, no custom domain |
| Location | automatic (or the closest region to the API) |

Key layout:

```
media/workspaces/<workspaceId>/assets/<assetId>/original          the user's upload
tmp/workspaces/<workspaceId>/jobs/<jobId>/<assetId>/<shape>.<ext>  a platform render
```

`media/` holds uploaded files and is emptied by the application as soon as no post needs them
(see [media-relay.md](./media-relay.md#5-cleanup)). `tmp/` holds publishing copies and is covered by the lifecycle rule below.

## 2. Lifecycle rule (required)

Add an object-expiry rule on the **`tmp/` prefix** only, deleting objects **1 day** after
creation:

- Cloudflare dashboard → R2 → `kinsopa-media-temp` → Settings → Object lifecycle rules →
  Add rule.
- Name: `kinsopa-temp-media-24h`
- Prefix: `tmp/`
- Action: Delete objects after **1 day**.

Keep `R2_TEMP_RETENTION_HOURS=24` in step with it: the API treats that age as the hard cutoff
and stops protecting an object at it. Do **not** put a lifecycle rule on `media/`: a scheduled post
may need its file weeks from now.

The rule is the safety net for everything the application cannot finish on its own: a crashed
worker between upload and bookkeeping, an orphaned object from a deploy, a publish nobody ever
confirmed.

## 3. API token

Dashboard → R2 → Manage R2 API Tokens → Create API token:

- Permissions: **Object Read & Write**
- Bucket scope: `kinsopa-media-temp` only

That yields the access key id and secret. The account id is on the R2 overview page.

## 4. Environment variables

| Variable | Required | Notes |
| --- | --- | --- |
| `R2_ACCOUNT_ID` | yes | builds the endpoint |
| `R2_ACCESS_KEY_ID` | yes | token from step 3 |
| `R2_SECRET_ACCESS_KEY` | yes | token from step 3 |
| `R2_BUCKET_NAME` | yes | defaults to `kinsopa-media-temp` |
| `R2_ENDPOINT` | no | defaults to `https://<R2_ACCOUNT_ID>.r2.cloudflarestorage.com` |
| `R2_PUBLIC_URL` | no | **not used for publishing media** — kept for a future permanent public asset |
| `MEDIA_SIGNED_URL_TTL_SECONDS` | no | presigned link lifetime, default `21600` (6 h) |
| `R2_TEMP_RETENTION_HOURS` | no | default `24`; must match the lifecycle rule |
| `R2_DELETE_MAX_ATTEMPTS` | no | default `8` |
| `MEDIA_RETENTION_HOURS` | no | default `720`: an upload no post ever used |
| `MEDIA_FAILED_RETENTION_HOURS` | no | default `168`: files of a failed post, kept for a retry |
| `SERVER_RENDER_MAX_MB`, `SERVER_RENDER_MAX_SECONDS`, `SERVER_RENDER_MAX_EDGE` | no | limits of the server-side video conversion, default `250`, `600`, `1920` |
| `ADMIN_USER_IDS` | no | Clerk user ids allowed to run the administrator check; empty means nobody |
| `MEDIA_TMP_DIR` | no | scratch space only (the copy ffprobe reads, ffmpeg output), default `/tmp/kinsopa-media` |

Credentials belong in the API's secret store only, never in a file in the repository.

The API image also needs `ffmpeg` and `ffprobe`: the upload's `complete` step runs `ffprobe` on the
downloaded object and publishing renders with `ffmpeg`. `api/Dockerfile` installs them in its
runtime stage (`apk add --no-cache ffmpeg`) and fails the build unless `command -v ffmpeg` and
`command -v ffprobe` both succeed there. The API resolves each binary to an absolute path — asking
`command -v` first and falling back to `/usr/bin`, `/usr/local/bin`, `/bin`, … so an overridden
`PATH` does not look like a missing package. At startup it logs `media tools ready` with both paths
and versions, or an error naming the missing binary and the `PATH`; `GET /healthz` reports the same
result as `mediaTools.ffmpeg` and `mediaTools.ffprobe` (`available`, `version`, `path`). `path: null`
means the binary is not in the image; `available: false` with a path means it will not run.

### Browser upload CORS

The browser uploads parts directly to the API with `PUT /v1/media/part` (separate origin from the
web app in production). The API answers preflights for `PUT` and allows the `content-type` and
`authorization` headers, but only for origins listed in `WEB_ORIGIN`. Wildcard entries are ignored.
If the browser fails before the request reaches the API, check that `WEB_ORIGIN` contains the exact
web origin (scheme, host and port) and that the API's preflight answer includes `PUT`.

There is no local fallback and no media directory on the API host. With the values missing the API
still boots, logs a warning at startup, and answers every upload and publish with
`503 media_storage_unavailable` naming the variables to set. That is deliberate: a file on the API
host cannot be fetched by a platform, is lost with the next deploy, and on a host without a
writable data volume fails outright (`EACCES: permission denied, mkdir '/data'`).

## 5. What the code does with the bucket

- **Upload**: the browser's parts are relayed into one S3 **multipart upload** — the session
  creates it (`CreateMultipartUpload`), each `PUT /v1/media/part` becomes an `UploadPart`, and
  `complete` assembles the object (`CompleteMultipartUpload`). Nothing is staged on the API host.
  The upload id and the part ETags live on the `media_assets` row, so a retried part or a
  restarted API resumes the same upload. An abandoned session is aborted
  (`AbortMultipartUpload`) by the sweep, so its parts do not linger.
- **Renders** (only for a file the browser could not convert): one `PutObject` per object, streamed from scratch space with `ContentLength` and
  `Cache-Control: private, no-store`. A row says `ready` only once its object exists.
- **Download by a provider**: a presigned `GetObject` URL, generated locally (no API call, no
  Class A operation), valid for the whole download window.
- **Download by us**: only when a render has to be produced (one streamed `GetObject` per new
  shape) or an adapter uploads bytes itself. A cached render costs no read at all.
- **Delete**: `DeleteObject`, idempotent — R2 answers 204 for a key that is already gone, which
  is what makes a retried cleanup safe.
- **Monitoring**: `GET /healthz` reports the store in use plus Class A / Class B operation counts
  and uploaded bytes since the process started. Cloudflare's dashboard remains the authority for
  storage size and billing.

Cost shape, deliberately: one upload per shape rather than per destination, presigning instead
of proxying provider downloads through the API, cached renders reused across destinations and
posts, and deletion as soon as the last destination is done.

### Requests per upload

| Step | S3 operation | Class | Count |
| --- | --- | --- | --- |
| `POST …/media` | `CreateMultipartUpload` | A | 1 |
| `PUT /v1/media/part` | `UploadPart` | A | 1 per part (`UPLOAD_PART_MB`, default 8 MB) |
| `POST …/complete` | `CompleteMultipartUpload` | A | 1 |
| `POST …/complete` | `GetObject` (the copy ffprobe reads) | B | 1 |
| failure only | `AbortMultipartUpload` or `DeleteObject` | free | 1 |

A file of up to 8 MB therefore costs 3 Class A requests and 1 Class B. An upload makes no
`PutObject` (renders do) and no `HeadObject`. The SDK sends a request up to 3 times when the
failure is temporary (network, 429, 5xx), never for a refusal such as `AccessDenied`.

### Diagnostic log

Every line is JSON with an `event`, and every line of one upload has the same `uploadId`, which
is the asset id. `LOG_LEVEL` must be `info` or lower to see the whole sequence.

- `upload.received`, `upload.validation_started`, `upload.validation_completed`,
  `upload.step_started`, `upload.step_completed`, `upload.completed`, `upload.failed`
- `r2.client_initialized` (once per process), or `r2.client_unavailable`
- `r2.<operation>_started | _succeeded | _failed`, named after the operation that really ran:
  `create_multipart_upload`, `upload_part`, `complete_multipart_upload`, `get_object`,
  `delete_object`, `abort_multipart_upload`, `put_object`
- `r2.request_retried`, with the error that caused the retry
- `r2.cleanup_started`, `r2.cleanup_completed`
- `upload.diagnostic_summary`: totals when the upload completes, fails, or is `abandoned` (16
  minutes without another request). `classARequests` counts requests on the wire, retries included.
  Totals live in memory: `coversWholeUpload: false` means another instance or an earlier process
  handled part of the upload.

`AccessDenied` is logged with `errorCategory: authorization`, but R2 is reported to give the same
answer for a wrong secret and for a bucket outside the token's scope, so `diagnosis` lists what to
check instead of naming one cause. Failed R2 requests outside an upload (publishing, the sweep) are
logged too, without an `uploadId`.

### Administrator check

`POST /v1/admin/diagnostics/r2` writes one small object under `tmp/diagnostics/`, reads it back,
compares it and deletes it, then reports each stage. Only the Clerk user ids in `ADMIN_USER_IDS`
can call it; any other signed-in user gets a 404. From the browser console of the signed-in web app:

```js
await fetch('https://api.kinsopa.com/v1/admin/diagnostics/r2', {
  method: 'POST',
  headers: { authorization: `Bearer ${await window.Clerk.session.getToken()}` },
}).then((response) => response.json());
```

## 6. Database

Migration `api/drizzle/0004_*.sql` adds:

- `media_objects` — the temporary object registry (key, workspace, asset, post, producing job,
  state `stored | deleting | deleted | failed`, attempts, `next_attempt_at`, `expires_at`,
  `last_error`, `deleted_at`).
- `media_object_refs` — one row per publishing destination holding an object (`held` or
  `released`), unique on (object, job).

`media_assets.storage_key` and `media_renders.storage_key` now hold bucket keys
(`media/…` and `tmp/…`) instead of paths. Neither table has a foreign key to a workspace for the
temporary objects on purpose: cleanup must still find an object after the post, the asset or the
workspace has been deleted.

## 7. Remaining manual steps

Production runs on **Northflank**, which this repository cannot reach: these steps are done in the
Northflank console and the Cloudflare dashboard, by hand.

1. Create the bucket, the API token and the `tmp/` lifecycle rule (sections 1–3). Optionally also
   add a lifecycle rule that aborts **incomplete multipart uploads** after 1 day: the API aborts
   its own abandoned uploads, and the rule catches the ones it cannot (a crashed instance).
2. Add the four `R2_*` values to the API service's secret/environment variables on Northflank
   (see `DEPLOY.md`), not to any file in the repository. Uploads answer 503 until they exist.
3. Release so the migrations apply (`node dist/db/migrate.js`, or the API's own `AUTO_MIGRATE` on
   start, which applies `api/drizzle/0003_*.sql` and `0004_*.sql`), then check
   `GET https://api.kinsopa.com/healthz`: `media.backend` must read `r2`.
4. Publish one image post and confirm in the Cloudflare dashboard that the object appears under
   `media/…` and disappears once the last destination is done.
5. Nothing else: no CORS rule (the bucket is never called from a browser), no public domain, no
   queue, no extra service.
