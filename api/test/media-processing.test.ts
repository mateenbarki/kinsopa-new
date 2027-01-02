import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { planMedia, type ImageProfile, type VideoProfile } from '@kinsopa/shared';
import { probeMedia } from '../src/media/probe.js';
import { renderImage, renderVideo } from '../src/media/process.js';

/**
 * The media pipeline against real ffmpeg: metadata is read from the bytes, and a
 * variant is produced per platform shape. These are the numbers the composer and
 * the adapters depend on, so they are checked against the actual encoder.
 */

const run = promisify(execFile);
const FFMPEG_TIMEOUT = 60_000;

let dir = '';

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'kinsopa-media-test-'));
  await run('ffmpeg', [
    '-y',
    '-f',
    'lavfi',
    '-i',
    'testsrc=size=1200x1600:rate=1',
    '-frames:v',
    '1',
    path.join(dir, 'photo.png'),
  ]);
  await run('ffmpeg', [
    '-y',
    '-f',
    'lavfi',
    '-i',
    'testsrc=size=1080x1920:rate=30',
    '-t',
    '2',
    '-pix_fmt',
    'yuv420p',
    '-c:v',
    'libx264',
    path.join(dir, 'clip.mp4'),
  ]);
  // A PDF renamed as a JPEG: the extension must not be trusted.
  await writeFile(path.join(dir, 'not-an-image.jpg'), '%PDF-1.4\n1 0 obj\n<<>>\nendobj\n');
});

afterAll(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

describe('probeMedia', () => {
  it('reads real dimensions from an image', async () => {
    const probe = await probeMedia(path.join(dir, 'photo.png'));
    expect(probe.kind).toBe('image');
    expect(probe.mimeType).toBe('image/png');
    expect(probe.width).toBe(1200);
    expect(probe.height).toBe(1600);
  });

  it('reads duration and codecs from a video', async () => {
    const probe = await probeMedia(path.join(dir, 'clip.mp4'));
    expect(probe.kind).toBe('video');
    expect(probe.mimeType).toBe('video/mp4');
    expect(probe.width).toBe(1080);
    expect(probe.height).toBe(1920);
    expect(probe.durationSec).toBeGreaterThan(1.5);
    expect(probe.videoCodec).toBe('h264');
  });

  it('reads a WebP', async () => {
    const webp = path.join(dir, 'photo.webp');
    await run('ffmpeg', ['-y', '-i', path.join(dir, 'photo.png'), webp]);
    expect(await probeMedia(webp)).toMatchObject({ mimeType: 'image/webp', width: 1200, height: 1600 });
  });

  it('rejects a file whose bytes are not an image, whatever it is called', async () => {
    await expect(probeMedia(path.join(dir, 'not-an-image.jpg'))).rejects.toThrow();
  });
});

const MB = 1024 * 1024;

describe('renderImage', () => {
  it('crops to exactly the frame the planner asked for', async () => {
    const out = path.join(dir, 'feed.jpg');
    const plan = planMedia({
      facts: { kind: 'image', mimeType: 'image/png', sizeBytes: 1000, width: 1200, height: 1600, fit: 'crop' },
      platform: 'instagram',
      postType: 'image',
    });
    const profile = plan.profile as ImageProfile;
    const result = await renderImage({ sourcePath: path.join(dir, 'photo.png'), outPath: out, profile });

    expect([result.width, result.height]).toEqual([1200, 1500]);
    const bytes = await readFile(out);
    expect(bytes[0]).toBe(0xff);
    expect(bytes[1]).toBe(0xd8);
    expect(result.sizeBytes).toBe(bytes.length);
  });

  it('shows the background through transparency and padding, never black', async () => {
    const source = path.join(dir, 'transparent.png');
    await run('ffmpeg', [
      '-y', '-f', 'lavfi', '-i', 'color=red@0.0:s=400x200,format=rgba', '-frames:v', '1', source,
    ]);
    const out = path.join(dir, 'flattened.jpg');
    await renderImage({
      sourcePath: source,
      outPath: out,
      profile: {
        kind: 'image', mime: 'image/jpeg', width: 400, height: 400, mode: 'pad',
        background: '#ffffff', maxBytes: 8 * MB,
      },
    });
    const { stdout } = await run(
      'ffmpeg',
      ['-v', 'error', '-i', out, '-f', 'rawvideo', '-pix_fmt', 'gray', '-'],
      { encoding: 'buffer', maxBuffer: 10 * MB },
    );
    expect(stdout.reduce((lowest, value) => Math.min(lowest, value), 255)).toBeGreaterThan(250);
  });

  it('turns a sideways phone photo upright', async () => {
    const source = path.join(dir, 'sideways.jpg');
    const plain = path.join(dir, 'plain.jpg');
    await run('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'testsrc=size=400x300:rate=1', '-frames:v', '1', plain]);
    // An EXIF block that says "rotate a quarter turn", as a phone writes it.
    const exif = Buffer.from(
      'ffe10022457869660000' + '4d4d002a00000008' + '0001' + '011200030000000100060000' + '00000000',
      'hex',
    );
    const bytes = await readFile(plain);
    await writeFile(source, Buffer.concat([bytes.subarray(0, 2), exif, bytes.subarray(2)]));

    expect(await probeMedia(source)).toMatchObject({ width: 300, height: 400 });
    const out = path.join(dir, 'upright.jpg');
    const result = await renderImage({
      sourcePath: source,
      outPath: out,
      profile: {
        kind: 'image', mime: 'image/jpeg', width: 300, height: 400, mode: null,
        background: '#ffffff', maxBytes: 8 * MB,
      },
    });
    expect([result.width, result.height]).toEqual([300, 400]);
  });
});

describe('renderVideo', () => {
  const copy: VideoProfile = {
    kind: 'video', mime: 'video/mp4', operation: 'index', video: 'copy', audio: 'copy',
    width: 1080, height: 1920, mode: null, fps: null, videoBitrate: null, maxBytes: 300 * MB,
  };

  it('moves the index without touching the streams', async () => {
    const source = path.join(dir, 'clip.mp4');
    expect((await probeMedia(source)).details.indexFirst).toBe(false);
    const out = path.join(dir, 'indexed.mp4');
    await renderVideo({ sourcePath: source, outPath: out, profile: copy });

    const probe = await probeMedia(out);
    expect(probe.details.indexFirst).toBe(true);
    expect(probe).toMatchObject({ videoCodec: 'h264', width: 1080, height: 1920 });
    const hash = async (file: string) =>
      (await run('ffmpeg', ['-v', 'error', '-i', file, '-map', '0:v', '-c', 'copy', '-f', 'md5', '-'])).stdout;
    expect(await hash(out)).toBe(await hash(source));
  }, FFMPEG_TIMEOUT);

  it('re-encodes to the exact frame when the planner asks for it', async () => {
    const out = path.join(dir, 'padded.mp4');
    await renderVideo({
      sourcePath: path.join(dir, 'clip.mp4'),
      outPath: out,
      profile: {
        ...copy, operation: 'transcode', video: 'h264', width: 720, height: 720, mode: 'pad',
        fps: 24, videoBitrate: 1_000_000,
      },
    });
    const probe = await probeMedia(out);
    expect(probe).toMatchObject({ mimeType: 'video/mp4', videoCodec: 'h264', width: 720, height: 720 });
    expect(probe.details.fps).toBeCloseTo(24, 0);
    expect(probe.details.indexFirst).toBe(true);
  }, FFMPEG_TIMEOUT);
});
