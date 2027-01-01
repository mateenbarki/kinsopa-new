import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { renderProfileFor } from '@kinsopa/shared';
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

  it('rejects a file whose bytes are not an image, whatever it is called', async () => {
    await expect(probeMedia(path.join(dir, 'not-an-image.jpg'))).rejects.toThrow();
  });
});

describe('renderImage', () => {
  it('makes a JPEG inside the platform ratio and long-edge bound', async () => {
    const out = path.join(dir, 'feed.jpg');
    const result = await renderImage({
      sourcePath: path.join(dir, 'photo.png'),
      outPath: out,
      profile: renderProfileFor('instagram', 'image', 'image', 'crop'),
      mode: 'crop',
    });

    expect(result.width / result.height).toBeCloseTo(4 / 5, 1);
    expect(Math.max(result.width, result.height)).toBeLessThanOrEqual(1440);
    const bytes = await readFile(out);
    expect(bytes[0]).toBe(0xff);
    expect(bytes[1]).toBe(0xd8);
    expect(result.sizeBytes).toBe(bytes.length);
  });

  it('pads a story to 9:16 without cropping it', async () => {
    const out = path.join(dir, 'story.jpg');
    const result = await renderImage({
      sourcePath: path.join(dir, 'photo.png'),
      outPath: out,
      profile: renderProfileFor('instagram', 'story', 'image', null),
      mode: 'pad',
    });
    expect(result.width / result.height).toBeCloseTo(9 / 16, 1);
    expect(result.height).toBeLessThanOrEqual(1920);
  });
});

describe('renderVideo', () => {
  it('transcodes to H.264/AAC MP4 with a fast-start header', async () => {
    const out = path.join(dir, 'reel.mp4');
    const result = await renderVideo({
      sourcePath: path.join(dir, 'clip.mp4'),
      outPath: out,
      profile: renderProfileFor('instagram', 'video', 'video', null),
      mode: 'crop',
    });

    expect(result.durationSec).toBeGreaterThan(1.5);
    const probe = await probeMedia(out);
    expect(probe.mimeType).toBe('video/mp4');
    expect(probe.videoCodec).toBe('h264');
    const bytes = await readFile(out);
    // `moov` must come before `mdat` for progressive upload.
    expect(bytes.indexOf('moov')).toBeLessThan(bytes.indexOf('mdat'));
  }, FFMPEG_TIMEOUT);
});
