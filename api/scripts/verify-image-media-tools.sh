#!/bin/sh
# Checks that a built API image inspects uploads without FFmpeg and ffprobe.
#
#   docker build -f api/Dockerfile -t kinsopa-api:local .
#   sh api/scripts/verify-image-media-tools.sh kinsopa-api:local
#
# Every check runs in the image itself, as its own user. It is about that image only; for
# what is deployed see "Verifying the deployed image" in DEPLOY.md.
set -eu

image="${1:-}"
if [ -z "$image" ]; then
  echo "usage: $0 <image>" >&2
  exit 2
fi
fixtures="$(cd "$(dirname "$0")/../test/fixtures/media" && pwd)"

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

echo "== $image: no media tools"
docker run --rm --entrypoint sh "$image" -ec '
  for tool in ffmpeg ffprobe heif-convert magick convert vips gst-launch-1.0; do
    if command -v "$tool" || find / -xdev -type f -name "$tool" 2>/dev/null | grep .; then exit 1; fi
  done
  if find / -xdev -name "libav*.so*" 2>/dev/null | grep .; then exit 1; fi
' || fail "the image contains a media tool"

echo "== $image: reads pictures and videos, and refuses what only looks like one"
docker run --rm --volume "$fixtures:/media:ro" --entrypoint node "$image" --input-type=module -e '
  import { writeFileSync } from "node:fs";
  const { probeMedia } = await import("/app/api/dist/media/probe.js");
  const expected = {
    "photo.jpg": ["image/jpeg", 1200], "still.png": ["image/png", 321], "photo.webp": ["image/webp", 1200],
    "fast.mp4": ["video/mp4", 320], "late.mov": ["video/quicktime", 320], "vp9.webm": ["video/webm", 320],
  };
  for (const [name, [mimeType, width]] of Object.entries(expected)) {
    const found = await probeMedia(`/media/${name}`);
    console.log(name, found.mimeType, `${found.width}x${found.height}`, found.videoCodec ?? "");
    if (found.mimeType !== mimeType || found.width !== width) process.exit(1);
  }
  writeFileSync("/tmp/false.jpg", Buffer.from("\xff\xd8\xff<script>alert(1)</script>", "latin1"));
  const refused = await probeMedia("/tmp/false.jpg").then(() => false, () => true);
  process.exit(refused ? 0 : 1);
' || fail "the image does not read media as it should"

echo "OK: $image inspects media by itself"
