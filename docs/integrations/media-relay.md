# Media relay

Kinsopa keeps a post's media only while a post needs it. A file is uploaded straight to the
media store, rendered into the format each platform wants, served to the provider through a
short-lived signed link, and deleted once nothing references it. There is no media library the
user browses.

---

## 1. What exists

| Piece | Where |
| --- | --- |
| `media_assets` / `media_renders` tables | `api/src/db/schema.ts` — the uploaded original plus one row per processed render (profile, bytes, dimensions, cache key) |
| `temp_uploads` table | `api/src/db/schema.ts` — legacy part-upload bookkeeping |
| Env | `MEDIA_DIR` (default `/data/media`), `MEDIA_PUBLIC_BASE`, `MEDIA_URL_SECRET`, `MEDIA_TMP_DIR`, `MAX_UPLOAD_MB` (250), `UPLOAD_PART_MB` (8), `MIN_FREE_DISK_MB`, `MEDIA_RETENTION_HOURS` (720) |
| Media rules per platform | `PLATFORM_CAPABILITIES[key].media` (counts, MIME types, byte limits, aspect, duration, `requiresJpeg`) |
| Which rule applies per post type | `mediaRuleFor()` in `shared/src/postRules.ts` |
| Validation | `checkTarget()` in `shared/src/postRules.ts` — the composer and the API call the same function |
| Upload routes | `api/src/routes/media.ts` — `POST /v1/workspaces/:workspaceId/media` (signed part session), `PUT /v1/media/part?assetId&part&exp&sig` (raw bytes, one part), `POST /v1/workspaces/:workspaceId/media/:mediaId/complete`, `GET /v1/workspaces/:workspaceId/media` (recent uploads), `DELETE …/:mediaId`, and `GET /v1/media/:assetId` (the signed link a provider fetches) |
| Probe / render | `api/src/media/probe.ts` (ffprobe), `api/src/media/process.ts` (sharp for JPEG, ffmpeg for H.264/AAC MP4) |
| Store and cleanup | `api/src/services/media.ts` — `cleanupUnreferencedAssets()` deletes files older than `MEDIA_RETENTION_HOURS` that no variant references, plus abandoned uploads |
| Signed URL helper | `api/src/media/sign.ts` (HMAC-SHA256 over asset, part and expiry) |
| Publish-time preparation | `api/src/publish/media.ts` — picks the render each target needs, reusing the render cache |

Uploading is a session, not a request body: the API signs one URL per part, the browser PUTs
each part directly, and only the final `complete` call probes the file. No file body passes
through a JSON handler.

`MediaItem` (shared) already carries `kind`, `mimeType`, `sizeBytes`, `width`, `height`,
`durationSec` — the composer sends it with the variant, and the server must not trust it for
the real file.

## 2. Upload endpoint

`POST /v1/workspaces/:workspaceId/uploads` (multipart or raw body, chunked by the client)

1. Auth + `connection:manage`/`post:write`, then rate-limit per user.
2. Reject when `size > MAX_UPLOAD_MB` or free disk < `MIN_FREE_DISK_MB` (`fs.statfs`).
3. Stream to `${MEDIA_TMP_DIR}/${uuid}` — never buffer a whole video in memory.
4. Sniff the real type from the first bytes (do not trust `content-type`), then probe
   dimensions and duration with `ffprobe` (`fluent-ffmpeg` or a `child_process` call).
5. Reject a mismatch with the platform's `mimeTypes` / `maxBytesPerFile` / `durationSec` /
   `aspect` and say how to fix it.
6. Insert `temp_uploads` with `expires_at = now() + 2 hours`, return
   `{ uploadId, kind, mime, width, height, durationSec }`.
7. Resumable chunks: keep the same `uploadId` per chunk, `Content-Range` headers, and a
   `checksum` on the final chunk.

The browser never talks to the platforms. It uploads once, and the server fans out.

## 3. How each platform receives media

| Platform | How it takes the file |
| --- | --- |
| Facebook Pages | Direct multipart upload (`/photos`, `/videos`) |
| Instagram | **Needs a public HTTPS URL** — a signed, expiring link on `API_PUBLIC_URL` |
| Threads | Public URL for images/video |
| LinkedIn | Register upload → PUT bytes to the returned URL |
| YouTube | Resumable upload, streamed from disk |
| TikTok | Direct file upload (`FILE_UPLOAD`) or `PULL_FROM_URL` for photos |
| Pinterest | Image URL or base64; video via register/upload |
| X (later) | Chunked media upload |

Signed media URL format (needed by Instagram, Threads, TikTok photos, Pinterest):

```
GET /v1/media/:uploadId?exp=<unix>&sig=<hmac>
sig = base64url(HMAC-SHA256(uploadId + '.' + exp, MEDIA_URL_SECRET))
```

Validate `exp`, compare `sig` with `constantTimeEquals`, then stream the file. Links expire
in 15 minutes — long enough for a provider to fetch, short enough to be useless later. Never
make the path guessable and never serve a directory listing.

`MEDIA_URL_SECRET` should be derived from `TOKEN_ENCRYPTION_KEY` or set as its own secret;
either way it is not in git.

## 4. Conversion

Only convert when a platform demands it — and say so in the preview.

- Instagram images must be JPEG: re-encode PNG/WebP with `sharp` (`{ quality: 90 }`), keep
  the original dimensions within Instagram's range.
- Anything else keeps its original bytes. **No video transcoding**: validate and explain
  ("This clip is 15 minutes; YouTube accepts it, TikTok does not").
- The composer preview must show the converted result for that platform, not the original.

## 5. Cleanup

Delete a file as soon as every target that needed it has finished:

1. After the last variant of a post reaches a terminal state (published, failed,
   needs_review) → delete the file, set `temp_uploads.deleted_at`.
2. Hard expiry: a job every 5 minutes deletes rows where `expires_at < now()` and
   `deleted_at IS NULL`.
3. Startup sweep: delete files in `MEDIA_TMP_DIR` with no matching row (a crash mid-upload).
4. A missing file during publish is a hard failure for that variant: "This file expired.
   Please upload it again." Never publish a partial file.

`/tmp` is not durable. In production mount a volume or point `MEDIA_TMP_DIR` at an ephemeral
disk with enough room for one publish wave (250MB × concurrency).

## 6. Tests

- A file larger than the limit is rejected before it is written.
- A renamed `.png` claiming `video/mp4` is rejected by sniffing.
- A signed URL with a tampered `sig` or past `exp` returns 404.
- Files are gone after a successful publish, a failed publish and expiry.
- Free-disk guard rejects cleanly with a user-readable message.
