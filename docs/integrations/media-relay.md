# Media relay

Kinsopa keeps a post's media only while a post needs it. A picked file stays in the browser
until the user posts or schedules. Then the browser converts what a platform cannot take, uploads
only the finished files into a private Cloudflare R2 bucket, the providers download them through
presigned links, and they can be deleted once no post needs them any more. There is no public media
URL and no media library the user browses.

How a file is prepared and published: [media-preparation.md](./media-preparation.md).

Cloudflare setup, bucket rules and environment variables: [r2-media-storage.md](./r2-media-storage.md).

---

## 1. What exists

| Piece | Where |
| --- | --- |
| `media_assets` | `api/src/db/schema.ts` — one row per upload; `storage_key` is the object in the bucket (`media/workspaces/<ws>/assets/<id>/original`) |
| `media_renders` | copies earlier versions converted on the server. Unused; nothing is added |
| `media_objects` | deletions that are owed, and old temporary copies: key, workspace, post, deletion state, attempt count, `expires_at` |
| `media_object_refs` | one row per publishing destination that still needs an object (`held`) or is finished with it (`released`) |
| `temp_uploads` | legacy part-upload bookkeeping, unused |
| Storage driver | `api/src/media/storage.ts` (keys + backend), `api/src/media/r2.ts` (S3 commands) |
| Lifecycle | `api/src/publish/media-lifecycle.ts` — holds on temporary copies, the sweep, deletions and their retries |
| Retention | `api/src/publish/asset-retention.ts` — whether any post still needs an uploaded file |
| Automatic cleanup and its dry run | `api/src/publish/media-cleanup.ts`, `GET /v1/admin/media-cleanup` |
| Env | `R2_*`, `MEDIA_SIGNED_URL_TTL_SECONDS`, `R2_TEMP_RETENTION_HOURS`, `R2_DELETE_MAX_ATTEMPTS`, `MEDIA_TMP_DIR`, `MAX_UPLOAD_MB`, `UPLOAD_PART_MB`, `MEDIA_RETENTION_HOURS`, `MEDIA_FAILED_RETENTION_HOURS`, `MEDIA_CLEANUP_ENABLED` |
| Media rules per platform | `PLATFORM_CAPABILITIES[key].media` (counts, MIME types, byte limits, aspect, duration, `requiresJpeg`) |
| Which rule applies per post type | `mediaRuleFor()` in `shared/src/postRules.ts` |
| Validation | `checkTarget()` in `shared/src/postRules.ts` — the composer and the API call the same function |
| Upload routes | `api/src/routes/media.ts` — `POST /v1/workspaces/:workspaceId/media` (signed part session), `PUT /v1/media/part?assetId&part&exp&sig` (raw bytes, one part), `POST /v1/workspaces/:workspaceId/media/:mediaId/complete`, `GET /v1/workspaces/:workspaceId/media`, `DELETE …/:mediaId`, `GET …/media/limits`, `GET …/:mediaId/upload` (the missing parts of an interrupted upload), `GET …/:mediaId/source` (a stored file to convert in the browser), `GET /v1/media/:assetId` (the app's own links) and `GET /v1/media/relay/:workspaceId/:assetId` (photos for TikTok) |
| Probe | `api/src/media/probe.ts` (the header readers in `shared/src/media/`). Starts no other program, converts nothing |
| Publish-time preparation | `api/src/publish/media.ts` — asks the media service for the file this destination needs |
| Preview links | `api/src/media/sign.ts` (HMAC-SHA256 over asset, variant and expiry) |

Uploading is a session, not a request body: the API signs one URL per part, the browser PUTs
each part itself, and only the final `complete` call probes the file. No file body passes
through a JSON handler.

## 2. Upload → store → check

1. `POST …/media` creates the `media_assets` row (`status = uploading`), opens an R2 multipart
   upload for the original's key, and signs one URL per part.
2. `PUT /v1/media/part` relays one part into that multipart upload (`UploadPart`). The signed
   token is the credential; no session needed. Nothing is written to this host's disk.
3. `POST …/media/:id/complete` completes the multipart upload, reads the object back into scratch
   space, checks the byte count, and reads what the file really is from its headers. The client's
   `content-type`, the extension and what the browser found are never trusted; the browser does
   not even send what it found. What this check covers: [Upload checks](#upload-checks).
4. The row is marked `ready` only after those bytes have been read, so a `ready` row always points
   at an object that exists. The scratch copy is deleted immediately: the bucket is the only copy.

When storage does not answer during `complete`, nothing is thrown away: the row stays `uploading`
and the same call can be repeated. Only a verdict about the file itself (wrong size, not an image or
a video) or a permanent refusal by R2 ends the upload.

An interrupted upload is a row that still says `uploading`; `GET …/:id/upload` returns links for the
parts that are missing, for up to six hours. The sweep aborts its multipart upload and deletes it
after 24 hours, and keeps the row when the abort fails so it can try again. A retried `complete`
works because the part ETags live on the row, and an abandoned multipart upload's parts are removed by that abort (the bucket's lifecycle rule
catches the ones a crashed instance never aborted).

## 3. How each platform receives media

| Platform | How it takes the file | Adapter |
| --- | --- | --- |
| Facebook Pages | Image by URL; video by direct upload (`localFile()` → multipart) | yes |
| Instagram | **Needs a public HTTPS URL** — the presigned link | yes |
| TikTok | Video by direct upload (`localFile()`), photos by URL, from the API's own domain: [tiktok.md](./platforms/tiktok.md#6-publishing-photos) | yes |
| Threads | URL | adapter not built yet |
| LinkedIn | Register upload → PUT bytes | adapter not built yet |
| YouTube | Resumable upload, streamed from disk | adapter not built yet |
| Pinterest | Image URL | adapter not built yet |
| X | Chunked upload | adapter not built yet |

`PreparedMedia` carries two things: `url` (a presigned R2 link, valid for
`MEDIA_SIGNED_URL_TTL_SECONDS` — six hours by default, because a provider may fetch a video
long after the publish call returned) and `localFile()`, which downloads the object once, only
for adapters that upload bytes themselves. The engine deletes those local copies when the
attempt ends.

## 4. Conversion

The browser converts; the API does not. `planMedia()` in `shared/src/media/plan.ts` decides, from the
facts of a file, whether one platform can publish it unchanged. The browser asks it before uploading.
`publishableAsset()` asks it again at publish time, on what the API read from the stored bytes, and
fails the job with `preparation_required` when the answer is "convert".

## 5. Cleanup

Files are deleted automatically only when `MEDIA_CLEANUP_ENABLED=1`. **The default is off.** Turn it on
after reading the dry run: see `DEPLOY.md`, "Automatic media cleanup".

Independent of that switch:

- deleting a post, a file, a workspace or an account deletes its files, and a deletion R2 did not
  answer is asked again;
- an upload that fails its check is removed at once;
- old temporary copies under `tmp/` are removed as before, because the bucket's own rule removes them
  after a day anyway.

### Uploaded files (`media/`)

`assetInUse()` keeps a file while any post may still need it:

- a draft, or a scheduled post however far away its date is;
- a job that is queued, running, waiting to retry, or being confirmed by its platform;
- a destination that failed or needs a look, for `MEDIA_FAILED_RETENTION_HOURS` (7 days), so it can
  be retried by hand.

It is also kept while a destination's status says it is queued, publishing or processing, even if its
job cannot be found. With cleanup on, it is asked after every finished job and by the sweep. As soon
as the answer is no, the row is
deleted and the object's deletion is queued in the same transaction, so a bucket that does not
answer is asked again until it does. Saving, publishing and retrying a post lock the rows of its
files first, so a file can never be deleted while a post is being attached to it. A file no post ever
pointed at goes after `MEDIA_RETENTION_HOURS`. Deleting a post, a workspace or an account releases
its files too. "Use again" on a published post copies the text only: its files are gone.

A post that is deleted while a platform may be downloading its files leaves them to the sweep. A file
of another workspace cannot be attached to a post, so it cannot be deleted through one.

### Temporary copies (`tmp/`)

Only for copies earlier versions converted on the server. Each publishing job holds a reference to every copy it needs. The object is deleted only when
**no destination still holds it**:

1. A confirmed publish, a terminal failure, or a cancellation releases that job's holds.
2. `processing` (the provider accepted but has not confirmed) keeps the hold: acceptance is not
   consumption, and the provider may still be downloading.
3. Once released, the object is deleted immediately unless a sibling job of the same post is
   still queued or running — that job would reuse the object instead of uploading it again.
4. A failed delete is recorded with an attempt count and a backoff (1 min, 2, 4 … capped at an
   hour) and retried by the sweep, up to `R2_DELETE_MAX_ATTEMPTS`. Deleting a key that is
   already gone succeeds, so a retry is always safe.
5. Every object carries `expires_at = created + R2_TEMP_RETENTION_HOURS` (24 h). The sweep
   deletes at that age even if a destination still holds it, because the bucket's lifecycle
   rule removes it then anyway — this is what covers abandoned jobs and unconfirmed publishes.
6. Deleted rows are kept for a day as evidence, then dropped.

The sweep runs on the worker tick (every 30 minutes, and once at startup). It also hands jobs whose
process died in the middle of them to a person after an hour, so they cannot hold files forever.

## 6. Security

- The bucket is private. Platforms and previews only ever see presigned links or the API's own
  signed route; neither is stored in the database.
- Keys embed the workspace id and are never accepted from a client. Every asset lookup is scoped
  to the caller's workspace (`getAssetRow`, `publishableAsset`), so another workspace's id is a 404.
- R2 credentials live only in the API's environment and are never logged; a storage failure
  reports "could not be stored", not the S3 error.
- Preview links expire in 15 minutes, links to convert a stored file in an hour, provider links and the
  TikTok relay in six hours.

### Upload checks

All of these are made by the API, on its own numbers or on the stored bytes:

| Check | Where |
| --- | --- |
| Signed in, member of the workspace, allowed to upload; the file belongs to that workspace | `routes/media.ts`, `getAssetRow` |
| Declared size within `MAX_UPLOAD_MB` | `createUploadSession` |
| Each part: signed link, part number, exact size; the request body is bounded | `appendPart`, `bodyLimit` |
| Every part has arrived, and the stored object has exactly the declared number of bytes | `completeUpload` |
| Signature **and** structure of a JPEG, PNG, WebP, GIF, MP4, MOV, WebM or MKV, with a picture size | `probeMedia` |
| Picture or video, as declared | `assertProbeMatchesDeclaration` |
| Format, codecs, size, length, frame rate, bitrate and index against the platform's rules | `planMedia`, before a job is queued and again when it publishes |

Until January 2027 ffprobe made the last three possible. Without it:

- **Less is known about some files.** The length and frame rate of a fragmented MP4, the frame rate of
  a WebM or MKV that does not state it, and the channel count of MP3 in an MP4 stay unknown here. The
  browser knows all but the last. Unknown is never a reason to refuse, so a client that skips the
  browser's checks can queue such a file, and the platform then refuses it.
- **Damage inside the streams is not noticed.** ffprobe looked at the first packets. The API reads the
  index only: a file with a correct index and broken pictures is stored.
- **The reading happens in the API's own process.** ffprobe could be stopped after 30 seconds. The
  readers are bounded instead: at most 10,000 reads of a file, and no more than 16 MB at a time.
- **Fewer formats are stored**: see [Formats](./media-preparation.md#formats).

In return no uploaded file reaches FFmpeg's native parsers any more.

The `file-type` package was tried for the signatures and not added. It looks at the signature only: it
calls `FF D8 FF` followed by a script a JPEG, and an MP4 signature followed by zeros an MP4. Both are
refused here. It also brings nine packages and parsers for formats nobody uploads; its ASF parser had
an endless loop (CVE-2026-31808).

## 7. Tests

- `api/test/media-plan.test.ts` — the planner.
- `api/test/media-processing.test.ts` — the file check against what ffprobe said about the same files,
  refusals, and damaged files.
- `api/test/upload-validation.test.ts` — over HTTP: false metadata, sizes, and other people's files.
- `api/test/asset-retention.test.ts` — what keeps a file, failed deletions, interrupted uploads.
- `api/test/media-storage.test.ts` — the S3 commands, pass-through, refusals, the `tmp/` window.
- `api/test/no-server-conversion.test.ts` — records every process the API starts, which is none, with an
  empty `PATH`.
- `api/test/media-relay.test.ts` — the TikTok relay over a real socket.
- `api/test/publish-engine.test.ts` (`publishing media`) — several destinations, partial failures,
  retries and scheduled posts that share a file.
- `web/test/` — local selection, the order of a publish, conversion, uploads and progress.
