/**
 * The compatibility planner and the header readers it depends on.
 *
 * The readers run on files ffmpeg really wrote, and are compared with what ffprobe
 * says about the same file: the browser trusts the readers, the API trusts ffprobe,
 * and the two must not plan different things.
 */
import { execFile } from 'node:child_process';
import { mkdtemp, open, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  frameFor,
  localSupport,
  planMedia,
  planPublish,
  profileKey,
  readImageHeader,
  readVideoHeader,
  serverSupport,
  type MediaFacts,
  type PlatformKey,
  type VideoProfile,
} from '@kinsopa/shared';
import { probeMedia } from '../src/media/probe.js';

const MB = 1024 * 1024;
const run = promisify(execFile);

const image = (overrides: Partial<MediaFacts> = {}): MediaFacts => ({
  kind: 'image',
  mimeType: 'image/jpeg',
  sizeBytes: 2 * MB,
  width: 4000,
  height: 3200,
  ...overrides,
});
/** What a phone records: larger than the 1440 pixels everything used to become. */
const video = (overrides: Partial<MediaFacts> = {}): MediaFacts => ({
  kind: 'video',
  mimeType: 'video/mp4',
  sizeBytes: 20 * MB,
  width: 1080,
  height: 1920,
  durationSec: 20,
  videoCodec: 'h264',
  audioCodec: 'aac',
  audioChannels: 2,
  audioSampleRate: 48_000,
  fps: 29.97,
  indexFirst: true,
  fragmented: false,
  ...overrides,
});
const plan = (facts: MediaFacts, platform: PlatformKey, postType: 'image' | 'video' | 'story') =>
  planMedia({ facts, platform, postType });
const codes = (result: ReturnType<typeof planMedia>) => result.reasons.map((reason) => reason.code);
const to = (...platforms: PlatformKey[]) =>
  platforms.map((platform) => ({ id: `${platform}-1`, platform }));

describe('files that are published unchanged', () => {
  it('passes a large JPEG through to Instagram and Facebook', () => {
    for (const platform of ['instagram', 'facebook'] as const) {
      expect(plan(image(), platform, 'image')).toMatchObject({ action: 'original', profile: null });
    }
  });

  it('passes a PNG through to Facebook', () => {
    expect(plan(image({ mimeType: 'image/png' }), 'facebook', 'image').action).toBe('original');
  });

  it('passes an H.264/AAC MP4 through to all three platforms', () => {
    for (const platform of ['instagram', 'facebook', 'tiktok'] as const) {
      expect(plan(video(), platform, 'video').action).toBe('original');
    }
  });

  it('does not downscale a video that is larger than 1440 pixels', () => {
    const wide = video({ width: 1920, height: 1080 });
    expect(plan(wide, 'instagram', 'video').action).toBe('original');
    expect(plan(video({ width: 3840, height: 2160 }), 'facebook', 'video').action).toBe('original');
    expect(plan(video({ width: 3840, height: 2160 }), 'tiktok', 'video').action).toBe('original');
  });

  it('accepts HEVC in a MOV, as phones record it', () => {
    const phone = video({ mimeType: 'video/quicktime', videoCodec: 'hevc' });
    for (const platform of ['instagram', 'facebook', 'tiktok'] as const) {
      expect(plan(phone, platform, 'video').action).toBe('original');
    }
  });

  it('passes VP9 WebM through to TikTok only', () => {
    const webm = video({ mimeType: 'video/webm', videoCodec: 'vp9', audioCodec: 'opus', indexFirst: null });
    expect(plan(webm, 'tiktok', 'video').action).toBe('original');
    expect(plan(webm, 'instagram', 'video').action).toBe('convert');
  });

  it('does not treat an unknown detail as a reason to convert', () => {
    const sparse = video({ videoCodec: null, audioCodec: null, fps: null, indexFirst: null });
    expect(plan(sparse, 'instagram', 'video').action).toBe('original');
  });
});

describe('images that need a conversion', () => {
  it('makes a JPEG of a PNG for Instagram at full size', () => {
    const result = plan(image({ mimeType: 'image/png' }), 'instagram', 'image');
    expect(codes(result)).toEqual(['format']);
    expect(result.profile).toMatchObject({
      mime: 'image/jpeg',
      width: 4000,
      height: 3200,
      mode: null,
      background: '#ffffff',
    });
  });

  it('waits for the user before it crops or pads', () => {
    const tall = image({ width: 1000, height: 2000 });
    expect(plan(tall, 'instagram', 'image').action).toBe('blocked');
    const cropped = plan({ ...tall, fit: 'crop' }, 'instagram', 'image');
    expect(cropped.profile).toMatchObject({ width: 1000, height: 1250, mode: 'crop' });
    // Facebook has no ratio limit, so the choice made for Instagram does not touch it.
    expect(plan({ ...tall, fit: 'crop' }, 'facebook', 'image').action).toBe('original');
  });

  it('pads or crops to the nearest ratio the platform takes', () => {
    const wide = { width: 3000, height: 1000 };
    for (const mode of ['pad', 'crop'] as const) {
      const size = frameFor(wide, 1.91, mode);
      expect(size.width / size.height).toBeLessThanOrEqual(1.91);
      expect(size.width / size.height).toBeGreaterThan(1.9);
    }
    const tall = frameFor({ width: 999, height: 1777 }, 0.8, 'pad');
    expect(tall.width / tall.height).toBeGreaterThanOrEqual(0.8);
  });

  it('keeps a TikTok photo inside 1080p and says why', () => {
    const result = plan(image(), 'tiktok', 'image');
    expect(codes(result)).toEqual(['picture_size']);
    expect(result.profile).toMatchObject({ width: 1350, height: 1080 });
    expect(plan(image({ width: 1080, height: 1350 }), 'tiktok', 'image').action).toBe('original');
  });

  it('re-encodes a JPEG only because it is too heavy', () => {
    const result = plan(image({ sizeBytes: 9 * MB }), 'instagram', 'image');
    expect(codes(result)).toEqual(['file_size']);
    expect(result.profile).toMatchObject({ width: 4000, height: 3200, maxBytes: 8 * MB });
  });

  it('frames a story as 9:16 and leaves a 9:16 one alone', () => {
    expect(plan(image({ width: 1080, height: 1920 }), 'instagram', 'story').action).toBe('original');
    expect(plan(image(), 'instagram', 'story').profile).toMatchObject({
      width: 1080,
      height: 1920,
      mode: 'pad',
    });
  });

  it('refuses a format nobody can convert', () => {
    expect(plan(image({ mimeType: 'application/pdf' }), 'facebook', 'image').action).toBe('blocked');
  });
});

describe('videos that need a conversion', () => {
  const profileOf = (facts: MediaFacts, platform: PlatformKey) =>
    plan(facts, platform, 'video').profile as VideoProfile;

  it('only moves the index when that is all that is wrong', () => {
    const facts = video({ mimeType: 'video/quicktime', indexFirst: false });
    expect(profileOf(facts, 'instagram')).toMatchObject({
      operation: 'index',
      mime: 'video/quicktime',
      video: 'copy',
      audio: 'copy',
      videoBitrate: null,
    });
    expect(plan(facts, 'facebook', 'video').action).toBe('original');
  });

  it('re-wraps without encoding when only the container is wrong', () => {
    const mkv = video({ mimeType: 'video/x-matroska', indexFirst: null });
    expect(profileOf(mkv, 'instagram')).toMatchObject({
      operation: 'remux',
      video: 'copy',
      audio: 'copy',
      width: 1080,
      height: 1920,
    });
  });

  it('encodes WebM to H.264 and AAC at its own size', () => {
    const webm = video({ mimeType: 'video/webm', videoCodec: 'vp8', audioCodec: 'opus' });
    expect(profileOf(webm, 'instagram')).toMatchObject({
      operation: 'transcode',
      video: 'h264',
      audio: 'aac',
      width: 1080,
      height: 1920,
      fps: null,
    });
  });

  it('encodes only the audio when only the audio is wrong', () => {
    expect(profileOf(video({ audioCodec: 'pcm' }), 'instagram')).toMatchObject({
      operation: 'transcode',
      video: 'copy',
      audio: 'aac',
    });
  });

  it('limits size, frame rate and bitrate where Instagram documents a limit', () => {
    const uhd = plan(video({ width: 3840, height: 2160, fps: 120, sizeBytes: 150 * MB }), 'instagram', 'video');
    expect(codes(uhd)).toEqual(['picture_size', 'frame_rate', 'bitrate']);
    expect(uhd.profile).toMatchObject({ width: 1920, height: 1080, fps: 60 });
    expect((uhd.profile as VideoProfile).videoBitrate).toBeLessThanOrEqual(25_000_000);
  });

  it('makes a file that is too large fit, or refuses when nothing watchable would', () => {
    const heavy = planMedia({
      facts: video({ sizeBytes: 400 * MB, durationSec: 300 }),
      platform: 'facebook',
      postType: 'video',
      uploadLimitBytes: 250 * MB,
    });
    const { videoBitrate } = heavy.profile as VideoProfile;
    expect(((videoBitrate! + 160_000) * 300) / 8).toBeLessThan(250 * MB);
    expect(
      planMedia({
        facts: video({ sizeBytes: 4000 * MB, durationSec: 7200 }),
        platform: 'facebook',
        postType: 'video',
        uploadLimitBytes: 250 * MB,
      }).action,
    ).toBe('blocked');
  });

  it('produces something its own platform accepts unchanged', () => {
    const sources = [
      video({ mimeType: 'video/webm', videoCodec: 'vp8', audioCodec: 'vorbis', fps: 15 }),
      video({ width: 3840, height: 2160, fps: 240, sizeBytes: 200 * MB, audioChannels: 6 }),
      video({ width: 201, height: 321, mimeType: 'video/x-matroska', videoCodec: 'av1' }),
      video({ fragmented: true, indexFirst: true }),
    ];
    for (const platform of ['instagram', 'tiktok'] as const) {
      for (const facts of sources) {
        const { action, output } = plan(facts, platform, 'video');
        if (action === 'convert') expect(plan(output, platform, 'video').action).toBe('original');
      }
    }
  });
});

describe('one post, several destinations', () => {
  const publish = (media: MediaFacts[], postType: 'image' | 'video', ...platforms: PlatformKey[]) =>
    planPublish({ media, destinations: to(...platforms), postType });

  it('needs one upload and no conversion when every platform takes the original', () => {
    const result = publish([video()], 'video', 'instagram', 'facebook', 'tiktok');
    expect(result.outputs).toHaveLength(1);
    expect(result.outputs[0]).toMatchObject({ key: '0:original', profile: null });
    expect(new Set(Object.values(result.assignments).flat())).toEqual(new Set(['0:original']));
  });

  it('sends a PNG to Facebook and a JPEG of it to Instagram', () => {
    const result = publish([image({ mimeType: 'image/png' })], 'image', 'instagram', 'facebook');
    expect(result.outputs).toHaveLength(2);
    expect(result.assignments['facebook-1']).toEqual(['0:original']);
    expect(result.assignments['instagram-1']![0]).toMatch(/^0:v2-jpeg-4000x3200/);
  });

  it('shares one JPEG between platforms and applies the stricter size limit', () => {
    const result = publish([image({ mimeType: 'image/webp' })], 'image', 'facebook', 'instagram');
    expect(result.outputs).toHaveLength(1);
    expect(result.outputs[0]!.destinations).toHaveLength(2);
    expect(result.outputs[0]!.profile!.maxBytes).toBe(8 * MB);
  });

  it('shares one MP4 when one platform needs more than the other', () => {
    const webm = video({ mimeType: 'video/webm', videoCodec: 'vp9', audioCodec: 'opus' });
    for (const order of [['facebook', 'instagram'], ['instagram', 'facebook']] as const) {
      const result = publish([webm], 'video', ...order);
      expect(result.outputs).toHaveLength(1);
      expect(result.outputs[0]!.profile).toMatchObject({ video: 'h264', audio: 'aac' });
    }
  });

  it('uploads a phone video once when only its index has to move', () => {
    const phone = video({ mimeType: 'video/quicktime', indexFirst: false });
    for (const order of [['facebook', 'instagram'], ['instagram', 'facebook']] as const) {
      const result = publish([phone], 'video', ...order);
      expect(result.outputs).toHaveLength(1);
      expect(result.outputs[0]!.profile).toMatchObject({ operation: 'index', video: 'copy' });
      expect(result.outputs[0]!.destinations).toHaveLength(2);
    }
  });

  it('keeps the original for a platform that takes it when another needs an encode', () => {
    const result = publish([video({ width: 2160, height: 3840 })], 'video', 'facebook', 'instagram');
    expect(result.assignments['facebook-1']).toEqual(['0:original']);
    expect(result.outputs).toHaveLength(2);
  });

  it('never gives a platform a smaller picture to save a file', () => {
    const result = publish([image({ mimeType: 'image/webp' })], 'image', 'tiktok', 'instagram');
    expect(result.outputs.map((output) => output.profile?.width).sort()).toEqual([1350, 4000]);
  });

  it('keeps a carousel in order', () => {
    const media = [image(), image({ mimeType: 'image/png' }), image()];
    const result = publish(media, 'image', 'instagram');
    expect(result.assignments['instagram-1']!.map((key) => key.split(':')[0])).toEqual(['0', '1', '2']);
  });

  it('reports what still needs a decision', () => {
    const result = publish([image({ width: 3000, height: 1000 })], 'image', 'instagram', 'facebook');
    expect(result.blocked).toHaveLength(1);
    expect(result.blocked[0]!.destination.platform).toBe('instagram');
  });

  it('identifies a conversion by what it produces, not by who asked', () => {
    const webp = image({ mimeType: 'image/webp' });
    expect(profileKey(plan(webp, 'facebook', 'image').profile!)).toBe(
      profileKey(plan(webp, 'instagram', 'image').profile!),
    );
  });
});

describe('who can do the conversion', () => {
  const webm = video({ mimeType: 'video/webm', videoCodec: 'vp9', audioCodec: 'opus' });
  const transcode = plan(webm, 'instagram', 'video').profile!;
  const able = { worker: true, encodeH264: true, encodeAac: true, decodeVideo: ['h264', 'vp9'] };
  const limits = { maxBytes: 250 * MB, maxDurationSec: 600, maxEdge: 2560 };

  it('needs a worker, the source decoder and both encoders', () => {
    expect(localSupport(transcode, webm, able)).toEqual({ supported: true });
    for (const missing of [
      { worker: false },
      { encodeH264: false },
      { encodeAac: false },
      { decodeVideo: ['h264'] },
    ]) {
      expect(localSupport(transcode, webm, { ...able, ...missing }).supported).toBe(false);
    }
  });

  it('needs no codec at all to move an index', () => {
    const profile = plan(video({ indexFirst: false }), 'instagram', 'video').profile!;
    const none = { worker: true, encodeH264: false, encodeAac: false, decodeVideo: [] };
    expect(localSupport(profile, video(), none).supported).toBe(true);
  });

  it('keeps the server fallback to what a small container can encode', () => {
    expect(serverSupport(transcode, webm, limits).supported).toBe(true);
    expect(serverSupport(transcode, { ...webm, width: 3840 }, limits).supported).toBe(false);
    expect(serverSupport(transcode, { ...webm, durationSec: 900 }, limits).supported).toBe(false);
    expect(serverSupport(transcode, { ...webm, sizeBytes: 300 * MB }, limits).supported).toBe(false);
  });
});

describe('header readers', () => {
  let dir = '';
  const at = (name: string) => path.join(dir, name);
  const ffmpeg = (...args: string[]) => run('ffmpeg', ['-y', '-v', 'error', ...args]);
  const clip = ['-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=30', '-f', 'lavfi', '-i', 'sine=r=44100'];
  const h264 = ['-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p'];

  async function header(name: string) {
    const handle = await open(at(name), 'r');
    try {
      const { size } = await handle.stat();
      let largest = 0;
      const result = await readVideoHeader(async (offset, length) => {
        largest = Math.max(largest, length);
        const buffer = Buffer.alloc(length);
        const { bytesRead } = await handle.read(buffer, 0, length, offset);
        return buffer.subarray(0, bytesRead);
      }, size);
      return { ...result!, largest };
    } finally {
      await handle.close();
    }
  }

  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'kinsopa-plan-test-'));
    await ffmpeg(...clip, ...h264, '-c:a', 'aac', '-movflags', '+faststart', at('fast.mp4'));
    await ffmpeg(...clip, ...h264, '-c:a', 'aac', at('late.mov'));
    await ffmpeg(...clip, ...h264, '-c:a', 'libmp3lame', at('mp3.mp4'));
    await ffmpeg(...clip, ...h264, '-c:a', 'pcm_s16le', at('pcm.mov'));
    await ffmpeg(...clip, ...h264, '-c:a', 'aac', '-movflags', 'frag_keyframe+empty_moov', at('frag.mp4'));
    await ffmpeg(...clip, '-t', '2', '-c:v', 'libx265', '-tag:v', 'hvc1', '-c:a', 'aac', at('hevc.mp4'));
    await ffmpeg(...clip, '-t', '2', '-c:v', 'libvpx-vp9', '-c:a', 'libopus', at('vp9.webm'));
    await ffmpeg(...clip, ...h264, '-c:a', 'aac', at('h264.mkv'));
    await ffmpeg('-i', at('fast.mp4'), '-c', 'copy', '-metadata:s:v', 'rotate=90', at('turned.mp4'));
    for (const name of ['still.png', 'still.webp', 'still.jpg', 'still.gif']) {
      await ffmpeg('-f', 'lavfi', '-i', 'testsrc=size=321x123:rate=1', '-frames:v', '1', at(name));
    }
  }, 120_000);
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it.each([
    ['fast.mp4', 'video/mp4', 'h264', 'aac', true],
    ['late.mov', 'video/quicktime', 'h264', 'aac', false],
    ['mp3.mp4', 'video/mp4', 'h264', 'mp3', false],
    ['hevc.mp4', 'video/mp4', 'hevc', 'aac', false],
    ['vp9.webm', 'video/webm', 'vp9', 'opus', null],
    ['h264.mkv', 'video/x-matroska', 'h264', 'aac', null],
    ['turned.mp4', 'video/mp4', 'h264', 'aac', false],
  ])('agrees with ffprobe about %s', async (name, mimeType, videoCodec, audioCodec, moovFirst) => {
    const [read, probe] = [await header(name), await probeMedia(at(name))];
    expect(read).toMatchObject({ mimeType, videoCodec, audioCodec, moovFirst });
    expect(probe).toMatchObject({ mimeType, videoCodec, audioCodec });
    expect([read.width, read.height]).toEqual([probe.width, probe.height]);
    expect(read.durationSec).toBeCloseTo(probe.durationSec!, 1);
    expect(read.fps ?? 30).toBeCloseTo(probe.details.fps!, 0);
    // MP3 inside an MP4 does not carry its channel count in the header.
    if (audioCodec === 'aac') expect(read.audioChannels).toBe(probe.details.audioChannels);
    expect(read.audioSampleRate).toBe(probe.details.audioSampleRate);
    expect(read.largest).toBeLessThanOrEqual(256 * 1024);
  });

  it('gives a rotated video the size it is shown at', async () => {
    const { width, height } = await header('turned.mp4');
    expect([width, height]).toEqual([360, 640]);
  });

  it('recognises PCM audio and fragmented recordings', async () => {
    expect(await header('pcm.mov')).toMatchObject({ audioCodec: 'pcm' });
    expect(await header('frag.mp4')).toMatchObject({ fragmented: true });
  });

  it.each([
    ['still.png', 'image/png'],
    ['still.webp', 'image/webp'],
    ['still.jpg', 'image/jpeg'],
    ['still.gif', 'image/gif'],
  ])('reads the size of %s', async (name, mimeType) => {
    expect(readImageHeader(await readFile(at(name)))).toMatchObject({
      mimeType,
      width: 321,
      height: 123,
      orientation: 1,
    });
  });

  it('does not take a renamed file for a picture or a video', async () => {
    const pdf = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\nmore than twelve bytes');
    expect(readImageHeader(pdf)).toBeNull();
    expect(await readVideoHeader(async (from, length) => pdf.subarray(from, from + length), pdf.length)).toBeNull();
  });
});
