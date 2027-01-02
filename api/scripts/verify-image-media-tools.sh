#!/bin/sh
# Checks that a built API image really can inspect media.
#
#   docker build -f api/Dockerfile -t kinsopa-api:local .
#   sh api/scripts/verify-image-media-tools.sh kinsopa-api:local
#
# Every check runs in the image itself, as the image's own user (`kinsopa`), not
# on the host. It answers "does this Dockerfile produce an image that can run ffprobe,
# does the application find it, and is there nothing in it that converts media?" — the local image. It
# says nothing about what Northflank is running; see "Verifying the deployed
# image" in DEPLOY.md for that.
set -eu

image="${1:-}"
if [ -z "$image" ]; then
  echo "usage: $0 <image>" >&2
  exit 2
fi

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

# Runs the API's own startup check inside the image and prints its result. Used
# for both the normal PATH and a PATH without /usr/bin.
DETECT='
import("/app/api/dist/media/tools.js").then(async (tools) => {
  const status = await tools.refreshMediaTools();
  console.log(JSON.stringify(status));
  const { available, path, version } = status.ffprobe;
  process.exit(available && path && version ? 0 : 1);
}).catch((error) => {
  console.error(error);
  process.exit(1);
});
'

echo "== $image: ffprobe on PATH, with its version"
docker run --rm --entrypoint sh "$image" -ec '
  command -v ffprobe
  ffprobe -version | head -n 1
  test -x /usr/bin/ffprobe
' || fail "ffprobe is missing, not on PATH or not executable at /usr/bin/ffprobe"

# Kinsopa converts media on the user's device only. A converter in the image would be the
# first step back.
echo "== $image: nothing that converts media"
docker run --rm --entrypoint sh "$image" -ec '
  for tool in ffmpeg heif-convert magick convert vips gst-launch-1.0; do
    if command -v "$tool" || find / -xdev -type f -name "$tool" 2>/dev/null | grep .; then exit 1; fi
  done
' || fail "the image contains a media converter"

echo "== $image: the API's own detection finds ffprobe"
docker run --rm --entrypoint node "$image" -e "$DETECT" \
  || fail "the API's media-tools check did not find ffprobe"

# The failure this guards against is a PATH that lost /usr/bin: the files are in
# the image, the bare name does not resolve, and every upload fails. The lookup
# in api/src/media/tools.ts must still find it.
echo "== $image: the API still finds it when PATH lacks /usr/bin"
docker run --rm --entrypoint node --env PATH=/usr/local/bin:/bin "$image" -e "$DETECT" \
  || fail "the API could not find ffprobe when PATH does not contain /usr/bin"

echo "OK: $image can inspect media with ffprobe and cannot convert it"
