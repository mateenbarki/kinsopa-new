# Cloudflare R2 media storage

Publishing media — the files users upload, already in the form the platforms take — lives in one **private** R2 bucket. This page is the setup checklist and the reference for what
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
tmp/…                                                             copies of earlier versions, diagnostics
```

`media/` holds uploaded files. The application removes those no post needs any more once automatic
cleanup is switched on (see [media-relay.md](./media-relay.md#5-cleanup)). `tmp/` is covered by the lifecycle rule below.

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
| `MEDIA_CLEANUP_ENABLED` | no | default `0`: `1` lets the API delete files no post needs any more |
| `ADMIN_USER_IDS` | no | Clerk user ids allowed to run the administrator check; empty means nobody |
| `MEDIA_TMP_DIR` | no | scratch space only (the copy ffprobe reads, the copy sent to a platform that takes bytes), default `/tmp/kinsopa-media` |

Credentials belong in the API's secret store only, never in a file in the repository.

The API image also needs `ffprobe`, which the upload's `complete` step runs on the downloaded object.
It contains no `ffmpeg`: nothing is converted on the server. `api/Dockerfile` checks both at build
time, and `GET /healthz` reports `mediaTools.ffprobe`; see `DEPLOY.md`.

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
- **Download by a provider**: a presigned `GetObject` URL, generated locally (no API call, no
  Class A operation), valid for the whole download window. TikTok photos are the exception: they are streamed through the
  API, because TikTok only accepts a verified domain.
- **Download by us**: to check an upload, when an adapter sends the bytes itself, for previews and for
  the TikTok relay.
- **Delete**: `DeleteObject`, idempotent — R2 answers 204 for a key that is already gone, which
  is what makes a retried cleanup safe.
- **Monitoring**: `GET /healthz` reports the store in use plus Class A / Class B operation counts
  and uploaded bytes since the process started. Cloudflare's dashboard remains the authority for
  storage size and billing.

Cost shape, deliberately: one upload per distinct file rather than per destination, and presigning
instead of proxying provider downloads through the API wherever the platform allows it.

### Requests per upload

| Step | S3 operation | Class | Count |
| --- | --- | --- | --- |
| `POST …/media` | `CreateMultipartUpload` | A | 1 |
| `PUT /v1/media/part` | `UploadPart` | A | 1 per part (`UPLOAD_PART_MB`, default 8 MB) |
| `POST …/complete` | `CompleteMultipartUpload` | A | 1 |
| `POST …/complete` | `GetObject` (the copy ffprobe reads) | B | 1 |
| failure only | `AbortMultipartUpload` or `DeleteObject` | free | 1 |

A file of up to 8 MB therefore costs 3 Class A requests and 1 Class B. An upload makes no
`PutObject` and no `HeadObject`. The SDK sends a request up to 3 times when the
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
   `media/…`. It disappears after publishing only once `MEDIA_CLEANUP_ENABLED=1`; read the dry run
   first (`DEPLOY.md`).
5. Nothing else: no CORS rule (the bucket is never called from a browser), no public domain, no
   queue, no extra service.
