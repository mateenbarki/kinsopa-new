/**
 * What the API reads from real files, by which every upload is judged. Nothing here runs a
 * media tool: `ffprobe.json` holds what ffprobe said about the same files before it was
 * removed.
 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readVideoHeader } from '@kinsopa/shared';
import { ApiError } from '../src/lib/errors.js';
import { assertProbeMatchesDeclaration, probeMedia } from '../src/media/probe.js';
import reference from './fixtures/media/ffprobe.json' with { type: 'json' };
import { mediaFixture } from './helpers/media-fixtures.js';

type Facts = Record<string, string | number | boolean | null>;
const ffprobe = reference as Record<string, Facts>;

let dir = '';
beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'kinsopa-media-test-'));
});
afterAll(() => rm(dir, { recursive: true, force: true }));

async function fileOf(bytes: Uint8Array | string): Promise<string> {
  const file = path.join(dir, 'file');
  await writeFile(file, bytes);
  return file;
}
const hex = (value: string) => Buffer.from(value.replaceAll(' ', ''), 'hex');

describe('reading an upload', () => {
  it.each([
    'still.png', 'still.jpg', 'still.webp', 'still.gif', 'photo.jpg', 'photo.webp',
  ])('agrees with ffprobe about the picture %s', async (name) => {
    const { kind, mimeType, width, height } = ffprobe[name]!;
    expect(await probeMedia(mediaFixture(name))).toMatchObject({ kind, mimeType, width, height });
  });

  it.each([
    'fast.mp4', 'late.mov', 'mp3.mp4', 'pcm.mov', 'hevc.mp4', 'vp9.webm', 'h264.mkv', 'turned.mp4',
    'stereo24.mp4', 'twoaudio.mp4', 'mpeg4.mp4', 'prores.mov',
  ])('agrees with ffprobe about the video %s', async (name) => {
    const { details, ...facts } = await probeMedia(mediaFixture(name));
    const { durationSec, fps, audioCodec, audioChannels, ...exact } = ffprobe[name]!;
    expect({ ...facts, ...details }).toMatchObject(exact);
    expect(facts.durationSec).toBeCloseTo(durationSec as number, 2);
    expect(details.fps).toBeCloseTo(fps as number, 2);
    // ffprobe tells the kinds of PCM apart, which no platform rule does.
    expect(facts.audioCodec).toBe(audioCodec && (audioCodec as string).replace(/^pcm_.*/, 'pcm'));
    // MP3 inside an MP4 does not carry its channel count in the header.
    if (name !== 'mp3.mp4') expect(details.audioChannels).toBe(audioChannels);
  });

  it('does not know the length or rate of a fragmented recording, as ffprobe did', async () => {
    expect(ffprobe['frag.mp4']).toMatchObject({ durationSec: 2.066667, fps: 30 });
    expect(await probeMedia(mediaFixture('frag.mp4'))).toMatchObject({
      durationSec: null, videoCodec: 'h264', width: 320, details: { fps: null, fragmented: true },
    });
  });

  it('reads a sideways phone photo as it is shown', async () => {
    const plain = await readFile(mediaFixture('still.jpg'));
    // An EXIF block that says "rotate a quarter turn", as a phone writes it.
    const exif = hex(
      'ffe1 0022 457869660000 4d4d002a00000008 0001 011200030000000100060000 00000000',
    );
    const turned = Buffer.concat([plain.subarray(0, 2), exif, plain.subarray(2)]);
    expect(await probeMedia(await fileOf(turned))).toMatchObject({ width: 123, height: 321 });
  });

  it('finds the size of a JPEG behind more than a megabyte of metadata', async () => {
    const plain = await readFile(mediaFixture('still.jpg'));
    const block = Buffer.concat([hex('ffe2 ffff'), Buffer.alloc(0xfffd)]);
    const long = Buffer.concat([plain.subarray(0, 2), ...Array<Buffer>(20).fill(block), plain.subarray(2)]);
    expect(await probeMedia(await fileOf(long))).toMatchObject({ width: 321, height: 123 });
  });
});

describe('refusing an upload', () => {
  it.each([
    ['a PDF', '%PDF-1.4\n1 0 obj\n<<>>\nendobj\n'],
    ['a web page', '<!doctype html><script>alert(1)</script>'],
    ['an SVG', '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>'],
    ['a zip', hex('504b0304 1400 0000 0800 00000000 00000000 00000000')],
    ['a program', hex('7f454c46 02010100 00000000 00000000 03003e00')],
    ['nothing', ''],
    // The right first bytes are not enough: what has to follow them is checked too.
    ['a script behind a JPEG signature', Buffer.concat([hex('ffd8ff'), Buffer.from('<script>alert(1)</script>')])],
    ['a PNG signature alone', Buffer.concat([hex('89504e470d0a1a0a'), Buffer.alloc(64)])],
    ['an MP4 signature alone', Buffer.concat([hex('00000018 66747970 69736f6d'), Buffer.alloc(200)])],
    ['a Matroska signature alone', Buffer.concat([hex('1a45dfa3'), Buffer.alloc(200)])],
  ])('%s', async (_name, bytes) => {
    await expect(probeMedia(await fileOf(bytes))).rejects.toMatchObject({ statusCode: 400 });
  });

  it.each([
    'clip.avi', 'stream.mpegts', 'still.bmp', 'still.tiff', 'sound.mp3', 'sound.m4a', 'photo.heic', 'still.avif',
  ])('%s, which no platform is ever given', async (name) => {
    await expect(probeMedia(mediaFixture(name))).rejects.toMatchObject({ statusCode: 400 });
  });

  it('a video that was declared to be a picture', async () => {
    const probe = await probeMedia(mediaFixture('fast.mp4'));
    expect(() => assertProbeMatchesDeclaration(probe, 'image/jpeg')).toThrow(/not an image/);
  });
});

describe('a file made to cause trouble', () => {
  it('ends in an answer or a refusal, whatever is damaged', async () => {
    // Repeatable pseudo-random damage.
    let seed = 7;
    const random = (below: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % below;
    };
    const names = ['fast.mp4', 'frag.mp4', 'late.mov', 'vp9.webm', 'h264.mkv', 'still.jpg', 'still.webp', 'still.png'];
    const originals = await Promise.all(names.map((name) => readFile(mediaFixture(name))));
    let refused = 0;
    for (let round = 0; round < 1600; round += 1) {
      const bytes = Buffer.from(originals[round % originals.length]!);
      for (let change = 0; change <= random(12); change += 1) {
        bytes[random(round % 2 ? bytes.length : 1024)] = [0, 255, random(256)][random(3)]!;
      }
      const cut = random(4) === 0 ? bytes.subarray(0, random(bytes.length)) : bytes;
      try {
        const { width, height } = await probeMedia(await fileOf(cut));
        expect(width > 0 && height > 0).toBe(true);
      } catch (error) {
        expect(error).toBeInstanceOf(ApiError);
        refused += 1;
      }
    }
    expect(refused).toBeGreaterThan(100);
  }, 60_000);

  it('is given up when its index never ends', async () => {
    const box = (type: string, content: Buffer) => {
      const head = Buffer.alloc(8);
      head.writeUInt32BE(content.length + 8);
      head.write(type, 4, 'latin1');
      return Buffer.concat([head, content]);
    };
    const filler = Buffer.concat(Array<Buffer>(4000).fill(box('free', Buffer.alloc(0))));
    const tracks = Buffer.concat(Array<Buffer>(50).fill(box('trak', filler)));
    const file = await fileOf(Buffer.concat([box('ftyp', Buffer.from('isom0000')), box('moov', tracks)]));
    await expect(probeMedia(file)).rejects.toThrow(/damaged/);
  });

  it('never has more than a header in memory', async () => {
    for (const name of ['fast.mp4', 'late.mov', 'vp9.webm']) {
      const bytes = await readFile(mediaFixture(name));
      let largest = 0;
      // The same file with a claim to be 4 GB long.
      await readVideoHeader(async (from, length) => {
        largest = Math.max(largest, length);
        return bytes.subarray(from, from + length);
      }, 4 * 1024 ** 3);
      expect(largest).toBeLessThanOrEqual(256 * 1024);
    }
  });
});
