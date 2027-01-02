# Media for the tests

Generated patterns and tones, so the tests need neither FFmpeg nor ffprobe. The API and the web
tests use the same files.

`ffprobe.json` is what the API's ffprobe check (5.1.9) said about each file before it was replaced.
It is the reference the readers that took over are compared with. To add a file, make it with
FFmpeg and add what `ffprobe -show_format -show_streams` says about it. `photo.heic` was written
by libheif.
