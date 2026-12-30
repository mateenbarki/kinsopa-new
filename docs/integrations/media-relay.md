# Media relay

Kinsopa is a bridge: it never stores users' media. Files pass through the API to the
platform and are deleted. There is no media library.

---

## 1. What exists

| Piece | Where |
| --- | --- |
| `temp_uploads` table | `api/src/db/schema.ts` — `path`, `size_bytes`, `mime`, `checksum`, `expires_at`, `deleted_at` |
| Env | `MAX_UPLOAD_MB` (default 250), `MEDIA_TMP_DIR` (default `/tmp/kinsopa-media`), `MIN_FREE_DISK_MB` (default 512) |
| Media rules per platform | `PLATFORM_CAPABILITIES[key].media` (counts, MIME types, byte limits, aspect, duration, `requiresJpeg`) |
| Validation | `validateVariantContent()` in `shared/src/schemas.ts` |
| Signed URL helper | `signPayload()` in `api/src/lib/crypto.ts` (HMAC-SHA256, built for this) |
| Upload/purge routes | **Not built** |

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
