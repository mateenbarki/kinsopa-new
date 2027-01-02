# Media preparation in the browser

**Every conversion happens on the user's device.** There is no server-side conversion and no fallback
to one. The API stores files, checks them itself ([what it checks](./media-relay.md#upload-checks)) and
publishes them. Neither FFmpeg nor ffprobe is used anywhere.

What happens between choosing a file and the publishing job, and where to change it. Storage and
cleanup afterwards: [media-relay.md](./media-relay.md).

## The order

1. **Choosing** a file inspects it on the device (see [Inspection](#inspection)) and shows it
   through an object URL. Nothing is sent. "Save to drafts" keeps the files in this browser's
   IndexedDB; the server only learns their names.
2. **Post / Schedule** starts a `PublishRun` (`web/src/lib/publishing/run.ts`):
   plan → convert → check the result → upload → save the post → queue its jobs.
3. After that the server has everything. The page shows the post's own state from the API, also
   after a reload or on another device (`GET …/posts?status=active`).

A failed run can be started again: finished conversions are reused, a half-finished upload continues
with its missing parts, and the post is never created twice. Cancelling stops the worker, deletes what
was uploaded and leaves the composer as it was.

## Inspection

`inspectFile()` in `web/src/lib/media/files.ts` returns the `MediaFacts` the planner works with.

| File | Read by | Gives |
| --- | --- | --- |
| Video | Mediabunny in the worker (`worker/describeVideo.ts`) | container, codecs, size as shown, rotation, length, frame rate, number of audio tracks, channels, sample rate |
| Picture | its signature (`shared/src/media/imageHeader.ts`) and the browser's own `Image` | format, size as shown |
| HEIC the browser cannot open | libheif in the worker (`worker/heic.ts`) | size, and a preview |

The index position and fragmentation of an MP4, which Mediabunny does not report, come from
`shared/src/media/videoHeader.ts`. The API uses that reader for its own check, and its size and frame
rate are preferred here too, so both sides reach the same plan. It also reads the video alone where
the worker cannot start.

None of this is sent to the API. It decides what is prepared, never what is allowed.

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

`web/src/lib/media/worker/convert.worker.ts` inspects every video and does every conversion, one
worker per file. Pictures use the browser's own canvas and `index` is a few lines of our own.
Inspecting a video loads Mediabunny's readers; only `remux` and `transcode` load the rest
(`convertVideo.ts`). Both are separate files.
`@mediabunny/aac-encoder` is loaded only in a browser that cannot encode AAC itself. Results are
written to the browser's private file system instead of memory and removed after the publish.

Nothing is uploaded until every file is ready, and a converted file is read back and compared with
what its destinations ask for first. An uploaded video original is compared once more with what
the API read from it; if it will not do after all, it is removed and converted.

## Optional decoders

Loaded by the worker at the moment a file needs one, never before. Sizes are of the production build,
gzipped.

| Module | For | Size |
| --- | --- | --- |
| `mediabunny`, its readers | choosing any video | 106 KB |
| `mediabunny`, the rest (with our conversion code) | any `remux` or `transcode` | 30 KB |
| `@mediabunny/aac-encoder` | browsers that cannot encode AAC | 286 KB |
| `libheif-js` | HEIC photos the browser cannot open | 519 KB |
| `@hevcjs/mediabunny-plugin` | HEVC video the browser cannot decode | 192 KB |
| `@mediabunny/prores` | ProRes video | 49 KB |
| `@mediabunny/ac3` | Dolby (AC-3, E-AC-3) sound | 305 KB |

FFmpeg.wasm was not added. Its core alone is 35 MB (12 MB gzipped), and it encodes H.264 in software;
WebCodecs encodes in hardware where there is any. `libheif-js` is
LGPL-3.0: it is served unmodified as its own file, and its licence has to be listed wherever the app
lists third-party licences.

## When the browser cannot convert

1. `capabilities.ts` asks WebCodecs, counting the decoders above. H.264 is tried as High, Main and
   Baseline.
2. The worker has the last word: it can find out more once it opens the file.
3. Otherwise the run stops before any upload. The message names the file, the platform and what is
   missing, and says which browser or format works. There is no button that sends the file anyway.

If somebody skips the browser's checks, the API still refuses: `preparation_required`.

## Stored files

Posts from before this existed can hold files their platform would refuse. They are handled in
`PublishRun` too:

1. `GET …/media/:id/source` returns what the API read from it and a signed link (one hour).
2. The browser downloads the original to its private file system, converts it, checks it and uploads
   the result as a file of its own.
3. An old draft is published with the new file. For a post that was already sent, `PUT
   …/posts/:id/targets/:variantId/media` replaces the file and keeps text and schedule.
4. The original stays until the normal retention rules let it go.

A scheduled post cannot convert anything by itself. The worker reads the files of waiting posts ahead
of time (`inspectScheduledAssets`), and the Posts page then shows **Prepare files**. If nobody does
that, the job fails with `preparation_required`, its files are kept for `MEDIA_FAILED_RETENTION_HOURS`,
and **Retry** prepares them.

## What has been tested, and what has not

Tested on 2 January 2027 with generated test files of 2–4 seconds.

| | Result |
| --- | --- |
| Chrome 159, Linux desktop | Whole app. All conversions below |
| Firefox 162, Linux desktop | Conversions only, not the whole app. All worked |
| WebKit 27.2, Linux (Playwright) | Conversions only. Pictures, HEIC, repackaging and sound worked. It has no H.264 encoder, so videos that need encoding were refused with the explanation. This is **not Safari** |
| Safari on macOS and iOS | **Not tested** |
| Chrome and others on Android | **Not tested** |
| Real recordings from phones and cameras | **Not tested** |

Files: VP9/Opus WebM, H.264 MKV, MPEG-TS, AC-3 in MKV and M2TS, ProRes MOV, 4K HEVC MOV, WebP, PNG,
HEIC.

Known limits:

- **HDR.** A video that is published unchanged keeps its HDR. One that has to be encoded becomes
  ordinary colour, mapped by the browser. HLG and PQ test patterns came out without clipping, but
  darker in Chrome than in Firefox. Dolby Vision was not tested.
- **HEIC.** One 8-bit picture was tested. Photos over 64 megapixels are refused. Live Photos lose
  their motion, and HDR gain maps are ignored.
- **HEVC without hardware support** is decoded in software: a 2-second 4K clip took 6 to 20 seconds
  here. Long 4K recordings will be slow.
- **Memory.** Without a private file system (some private windows) a conversion is held in memory and
  refused above 150 MB.
- **Not supported:** AVI, WMV, FLV and other containers; MPEG-2, MPEG-4 Part 2 (DivX, Xvid) and VC-1
  video; DTS and TrueHD sound that has to be converted; camera RAW, TIFF, BMP and SVG pictures. The
  user is told to export another format.

## Formats

| | The browser takes | The API stores |
| --- | --- | --- |
| Pictures | JPEG, PNG, WebP, GIF, HEIC | JPEG, PNG, WebP, GIF |
| Videos | MP4, MOV, WebM, MKV, MPEG-TS | MP4, MOV, WebM, MKV |

What is only in the first column is always converted before the upload. AVI, MPEG-TS, BMP and TIFF
passed the API's check while it used ffprobe, but no platform was ever given one. Files stored in
those formats keep what was recorded about them, and MPEG-TS can still be prepared in the browser.

## Direct uploads to R2

Parts go through the API, which holds one part (8 MB) per request. Presigned part URLs would take it
out of the path, but need a CORS rule on the bucket that only its owner can add and test. They are not
implemented.
