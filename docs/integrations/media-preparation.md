# Media preparation in the browser

What happens between choosing a file and the publishing job, and where to change it. Storage and
cleanup afterwards: [media-relay.md](./media-relay.md).

## The order

1. **Choosing** a file reads its header on the device (`web/src/lib/media/files.ts`) and shows it
   through an object URL. Nothing is sent. "Save to drafts" keeps the files in this browser's
   IndexedDB; the server only learns their names.
2. **Post / Schedule** starts a `PublishRun` (`web/src/lib/publishing/run.ts`):
   plan → convert → upload → save the post → queue its jobs.
3. After that the server has everything. The page shows the post's own state from the API, also
   after a reload or on another device (`GET …/posts?status=active`).

A failed run can be started again: finished conversions are reused, a half-finished upload continues
with its missing parts, and the post is never created twice. Cancelling stops the worker, deletes what
was uploaded and leaves the composer as it was.

## The planner

`planMedia()` (one file, one platform) and `planPublish()` (one post, all destinations) in
`shared/src/media/plan.ts` are pure. Their rules are `MediaRule` and `StreamRule` in
`shared/src/platforms.ts`, with the document each comes from. A detail that is unknown is never a
reason to convert.

| | Passes unchanged | Converted when |
| --- | --- | --- |
| Instagram image | JPEG, 4:5–1.91:1, ≤ 8 MB | other format, too heavy, ratio (only after the user picks crop or pad) |
| Facebook image | JPEG or PNG, ≤ 10 MB | other format, too heavy |
| TikTok photo | JPEG or WebP within 1080×1920, ≤ 20 MB | PNG, larger, too heavy |
| Instagram video | MP4/MOV, H.264/HEVC, AAC ≤ 2 channels, 23–60 fps, ≤ 1920 wide, ≤ 25 Mbps, index first | anything else |
| Facebook video | MP4/MOV, H.264/HEVC/VP9/AV1, AAC; Reels 24–60 fps | anything else |
| TikTok video | MP4/MOV/WebM, H.264/HEVC/VP8/VP9, 23–60 fps, 360–4096 px a side | anything else |
| Stories | 9:16 | any other shape: padded to 1080×1920 |

Conversions are the smallest that work: `index` moves an MP4's index without touching the media,
`remux` changes the container and copies the streams, `transcode` encodes only the stream that is
wrong. Destinations that need the same file share it.

## The worker

`web/src/lib/media/worker/convert.worker.ts` does every conversion, one worker per file. It is not
started when nothing has to be converted. Pictures use the browser's own canvas, `index` is a few lines
of our own, and only `remux` and `transcode` load Mediabunny (`convertVideo.ts`), as a separate file.
`@mediabunny/aac-encoder` is loaded only in a browser that cannot encode AAC itself. Results are
written to the browser's private file system instead of memory and removed after the publish.

## When the browser cannot convert

`capabilities.ts` asks WebCodecs first; the worker has the last word. The user is told what is missing
and can let the server convert the original, if it is within `SERVER_RENDER_MAX_*`. An incompatible
file is never uploaded without that answer.

## Direct uploads to R2

Parts go through the API, which holds one part (8 MB) per request. Presigned part URLs would take it
out of the path, but need a CORS rule on the bucket that only its owner can add and test. They are not
implemented.
