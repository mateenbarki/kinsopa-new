import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { probeMedia } from '../src/media/probe.js';

/**
 * What ffprobe reads from real files. These are the facts an upload is judged by, so they
 * come from the bytes and never from the name or the browser. ffmpeg only makes the files
 * for these tests: the API itself never runs it.
 */

const run = promisify(execFile);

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

  it('reads a sideways phone photo as it is shown', async () => {
    const plain = path.join(dir, 'plain.jpg');
    const sideways = path.join(dir, 'sideways.jpg');
    await run('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'testsrc=size=400x300:rate=1', '-frames:v', '1', plain]);
    // An EXIF block that says "rotate a quarter turn", as a phone writes it.
    const exif = Buffer.from(
      'ffe10022457869660000' + '4d4d002a00000008' + '0001' + '011200030000000100060000' + '00000000',
      'hex',
    );
    const bytes = await readFile(plain);
    await writeFile(sideways, Buffer.concat([bytes.subarray(0, 2), exif, bytes.subarray(2)]));
    expect(await probeMedia(sideways)).toMatchObject({ width: 300, height: 400 });
  });

  it('rejects a file whose bytes are not an image, whatever it is called', async () => {
    await expect(probeMedia(path.join(dir, 'not-an-image.jpg'))).rejects.toThrow();
  });
});
