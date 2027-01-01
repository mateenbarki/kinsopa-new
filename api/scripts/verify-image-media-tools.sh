#!/bin/sh
# Checks that a built API image really can inspect media.
#
#   docker build -f api/Dockerfile -t kinsopa-api:local .
#   sh api/scripts/verify-image-media-tools.sh kinsopa-api:local
#
# Every check runs in the image itself, as the image's own user (`kinsopa`), not
# on the host. It answers "does this Dockerfile produce an image that can run
# ffmpeg and ffprobe, and does the application find them?" — the local image. It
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
  const ok = ["ffmpeg", "ffprobe"].every(
    (name) => status[name].available && status[name].path && status[name].version,
  );
  process.exit(ok ? 0 : 1);
}).catch((error) => {
  console.error(error);
  process.exit(1);
});
'

echo "== $image: both binaries on PATH, with versions"
docker run --rm --entrypoint sh "$image" -ec '
  command -v ffmpeg
  command -v ffprobe
  ffmpeg -version | head -n 1
  ffprobe -version | head -n 1
' || fail "ffmpeg and/or ffprobe are missing or not on PATH"

echo "== $image: both binaries executable at the documented paths"
docker run --rm --entrypoint sh "$image" -ec '
  test -x /usr/bin/ffmpeg && test -x /usr/bin/ffprobe
' || fail "/usr/bin/ffmpeg or /usr/bin/ffprobe is missing or not executable"

echo "== $image: the API's own detection finds both"
docker run --rm --entrypoint node "$image" -e "$DETECT" \
  || fail "the API's media-tools check did not find both binaries"

# The failure this guards against is a PATH that lost /usr/bin: the files are in
# the image, the bare name does not resolve, and every upload fails. The lookup
# in api/src/media/tools.ts must still find them.
echo "== $image: the API still finds both when PATH lacks /usr/bin"
docker run --rm --entrypoint node --env PATH=/usr/local/bin:/bin "$image" -e "$DETECT" \
  || fail "the API could not find ffmpeg/ffprobe when PATH does not contain /usr/bin"

echo "OK: $image can inspect media (ffmpeg + ffprobe, PATH and absolute paths)"
