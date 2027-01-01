# Media relay

Kinsopa keeps a post's media only while a post needs it. A file is uploaded once into a
private Cloudflare R2 bucket, rendered into the shape each platform wants, downloaded by the
provider through a presigned link, and deleted once no destination needs it any more. There is
no public media URL and no media library the user browses.

Cloudflare setup, bucket rules and environment variables: [r2-media-storage.md](./r2-media-storage.md).

---

## 1. What exists

| Piece | Where |
| --- | --- |
| `media_assets` | `api/src/db/schema.ts` — one row per upload; `storage_key` is the object in the bucket (`media/workspaces/<ws>/assets/<id>/original`) |
| `media_renders` | the render cache: one row per (asset, render shape) with the object key, bytes and dimensions |
| `media_objects` | the temporary object registry: key, workspace, post, producing job, deletion state, attempt count, `expires_at` |
| `media_object_refs` | one row per publishing destination that still needs an object (`held`) or is finished with it (`released`) |
| `temp_uploads` | legacy part-upload bookkeeping, unused |
| Storage driver | `api/src/media/storage.ts` (keys + backend), `api/src/media/r2.ts` (S3 commands) |
| Lifecycle | `api/src/publish/media-lifecycle.ts` — holds, releases, the sweep, retries |
| Env | `R2_*`, `MEDIA_SIGNED_URL_TTL_SECONDS`, `R2_TEMP_RETENTION_HOURS`, `R2_DELETE_MAX_ATTEMPTS`, `MEDIA_TMP_DIR`, `MAX_UPLOAD_MB`, `UPLOAD_PART_MB`, `MEDIA_RETENTION_HOURS` |
| Media rules per platform | `PLATFORM_CAPABILITIES[key].media` (counts, MIME types, byte limits, aspect, duration, `requiresJpeg`) |
| Which rule applies per post type | `mediaRuleFor()` in `shared/src/postRules.ts` |
| Validation | `checkTarget()` in `shared/src/postRules.ts` — the composer and the API call the same function |
| Upload routes | `api/src/routes/media.ts` — `POST /v1/workspaces/:workspaceId/media` (signed part session), `PUT /v1/media/part?assetId&part&exp&sig` (raw bytes, one part), `POST /v1/workspaces/:workspaceId/media/:mediaId/complete`, `GET /v1/workspaces/:workspaceId/media`, `DELETE …/:mediaId`, and `GET /v1/media/:assetId` (the preview link) |
| Probe / render | `api/src/media/probe.ts` (ffprobe), `api/src/media/process.ts` (ffmpeg: JPEG stills, H.264/AAC MP4) |
| Publish-time preparation | `api/src/publish/media.ts` — asks the media service for the shape this destination needs |
| Preview links | `api/src/media/sign.ts` (HMAC-SHA256 over asset, variant and expiry) |

Uploading is a session, not a request body: the API signs one URL per part, the browser PUTs
each part itself, and only the final `complete` call probes the file. No file body passes
through a JSON handler.

## 2. Upload → store → render

1. `POST …/media` creates the `media_assets` row (`status = uploading`), opens an R2 multipart
   upload for the original's key, and signs one URL per part.
2. `PUT /v1/media/part` relays one part into that multipart upload (`UploadPart`). The signed
   token is the credential; no session needed. Nothing is written to this host's disk.
3. `POST …/media/:id/complete` completes the multipart upload, reads the object back into scratch
   space, checks the byte count, and asks `ffprobe` what the file really is. The client's
   `content-type` and the extension are never trusted.
4. The row is marked `ready` only after those bytes have been read, so a `ready` row always points
   at an object that exists. The scratch copy is deleted immediately: the bucket is the only copy.

An interrupted upload is a row that still says `uploading`; the sweep aborts its multipart upload
and deletes it after 24 hours. A retried `complete` works because the part ETags live on the row,
and an abandoned multipart upload's parts are removed by that abort (the bucket's lifecycle rule
catches the ones a crashed instance never aborted).

## 3. How each platform receives media

| Platform | How it takes the file | Adapter |
| --- | --- | --- |
| Facebook Pages | Image by URL; video by direct upload (`localFile()` → multipart) | yes |
| Instagram | **Needs a public HTTPS URL** — the presigned link | yes |
| TikTok | Video by direct upload (`localFile()`), photos by URL | yes |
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

One render per *shape*, not per platform: `renderProfileFor()` ignores the platform, so
Instagram, Facebook and Threads asking for the same feed JPEG share one render row, one object
and one upload. The cache key is the spec (`v1-image-jpeg-1440-rauto-auto`), and a story (9:16)
or a crop/pad choice is a different key, rendered only when a destination needs it.

- Images become JPEG (EXIF rotation applied, long edge bounded, sRGB); a fit pads or centre-crops.
- Video becomes H.264/AAC MP4 with a fast-start header.
- Renders are produced in `MEDIA_TMP_DIR` scratch space, streamed into the bucket, and the
  scratch file is deleted in a `finally` block.

## 5. Cleanup

Each publishing job holds a reference to every object it needs. The object is deleted only when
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

The sweep runs on the worker tick (every 30 minutes, and once at startup). User uploads are a
different concern: `cleanupUnreferencedAssets()` removes originals nothing references after
`MEDIA_RETENTION_HOURS` (30 days), together with every temporary render of them.

## 6. Security

- The bucket is private. Platforms and previews only ever see presigned links or the API's own
  signed route; neither is stored in the database.
- Keys embed the workspace id and are never accepted from a client. Every asset lookup is scoped
  to the caller's workspace (`getAssetRow`, `renderAssetFor`), so another workspace's id is a 404.
- R2 credentials live only in the API's environment and are never logged; a storage failure
  reports "could not be stored", not the S3 error.
- Preview links expire in 15 minutes; provider links in six hours.

## 7. Tests

`api/test/media-storage.test.ts`:

- the store sends one streamed `PutObject` with a private cache header, presigns a link with an
  expiry and no secret, and treats a delete of a missing key as success;
- the same shape is uploaded once and reused by a second destination; a story gets its own object;
- an object survives one destination's release and dies with the last one;
- a failed delete is retried with a backoff, and an expired object is deleted even while held;
- another workspace's asset is refused.

`api/test/publish-engine.test.ts` (the `publishing media` block):

- an image post reaches the provider as a presigned link and its temporary object is deleted
  once the publish is confirmed;
- with two destinations, the shared object survives the first one finishing and is deleted only
  after the second — which fails — also finishes.
