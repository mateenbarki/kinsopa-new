/**
 * What the browser finds in a file before anything is sent: compared with what ffprobe said
 * about the same file, and with what the API will read from it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  planMedia,
  readVideoHeader,
  type MediaFacts,
  type PlatformKey,
  type PostTypeKey,
} from '@kinsopa/shared';
import ffprobe from '../../api/test/fixtures/media/ffprobe.json';
import { blobReader, inspectFile } from '../src/lib/media/files';
import { describeVideo } from '../src/lib/media/worker/describeVideo';
import type { WorkerRequest, WorkerResponse } from '../src/lib/media/worker/messages';
import { InspectionWorker, pngFile } from './helpers';
import { objectUrls } from './setup';

const urls = import.meta.glob<string>('../../api/test/fixtures/media/*.*', {
  query: '?url&inline',
  import: 'default',
});
async function fixture(name: string, type = ''): Promise<File> {
  const url = await urls[`../../api/test/fixtures/media/${name}`]!();
  const bytes = Uint8Array.from(atob(url.split(',')[1]!), (char) => char.charCodeAt(0));
  return new File([bytes], name, { type });
}
type Name = keyof typeof ffprobe;
const reference = (name: Name) => ffprobe[name] as unknown as MediaFacts;

const VIDEOS = [
  'fast.mp4', 'late.mov', 'frag.mp4', 'mp3.mp4', 'pcm.mov', 'hevc.mp4', 'vp9.webm', 'h264.mkv',
  'stream.mpegts', 'turned.mp4', 'stereo24.mp4', 'twoaudio.mp4', 'mpeg4.mp4', 'prores.mov',
] as const satisfies Name[];

beforeEach(() => {
  InspectionWorker.tasks = [];
  vi.stubGlobal('Worker', InspectionWorker);
});

describe('a video, read by Mediabunny', () => {
  it.each(VIDEOS)('%s is what ffprobe said it is', async (name) => {
    const facts = await describeVideo(await fixture(name));
    const expected = reference(name);
    for (const field of ['kind', 'mimeType', 'width', 'height', 'videoCodec', 'indexFirst', 'fragmented'] as const) {
      expect(facts[field], field).toBe(expected[field]);
    }
    expect(facts.audioCodec).toBe(expected.audioCodec?.replace(/^pcm_.*/, 'pcm') ?? null);
    expect(facts.audioSampleRate).toBe(expected.audioSampleRate);
    expect(Math.abs(facts.durationSec! - expected.durationSec!)).toBeLessThan(0.05);
    expect(facts.fps).toBeCloseTo(expected.fps!, 1);
  });

  it('comes with its rotation and its number of audio tracks', async () => {
    expect(await describeVideo(await fixture('turned.mp4'))).toMatchObject({ rotation: 270, audioTracks: 1 });
    expect(await describeVideo(await fixture('twoaudio.mp4'))).toMatchObject({ rotation: 0, audioTracks: 2 });
    expect(await describeVideo(await fixture('prores.mov'))).toMatchObject({ audioTracks: 0 });
  });

  it.each(['clip.avi', 'sound.m4a', 'sound.mp3', 'still.jpg'])('refuses %s', async (name) => {
    await expect(inspectFile(await fixture(name), 'video')).rejects.toMatchObject({ name: 'UnreadableFileError' });
  });

  it('leads to the same plan as what the API reads from it', async () => {
    const targets: [PlatformKey, PostTypeKey][] = [
      ['instagram', 'video'], ['instagram', 'story'], ['facebook', 'video'], ['tiktok', 'video'],
    ];
    for (const name of VIDEOS) {
      const file = await fixture(name);
      const here = await inspectFile(file, 'video');
      const header = await readVideoHeader(blobReader(file), file.size);
      // The API refuses a transport stream. It is never sent one: no platform takes it.
      const there = header && { ...here, ...header, indexFirst: header.moovFirst };
      for (const [platform, postType] of targets) {
        const plan = planMedia({ facts: here, platform, postType });
        if (!there) expect(plan.action).toBe('convert');
        else expect(planMedia({ facts: there, platform, postType }).action, `${name} ${platform}`).toBe(plan.action);
      }
    }
  });
});

describe('a browser that cannot start the worker', () => {
  it('still reads the common containers', async () => {
    vi.stubGlobal('Worker', undefined);
    expect(await inspectFile(await fixture('fast.mp4'), 'video')).toMatchObject({
      mimeType: 'video/mp4', videoCodec: 'h264', durationSec: 2, width: 320,
    });
  });
});

describe('a picture', () => {
  it.each(['still.png', 'still.jpg', 'still.webp', 'still.gif'] as const)(
    '%s is opened by the browser itself, without a worker',
    async (name) => {
      const { mimeType, width, height } = reference(name);
      expect(await inspectFile(await fixture(name), 'image')).toMatchObject({ mimeType, width, height });
      expect(InspectionWorker.tasks).toEqual([]);
      expect(objectUrls.size).toBe(0);
    },
  );

  it('has the size the browser shows it at', async () => {
    vi.stubGlobal('Image', class {
      onload = () => {};
      naturalWidth = 300;
      naturalHeight = 400;
      set src(_url: string) { queueMicrotask(() => this.onload()); }
    });
    expect(await inspectFile(pngFile('turned.png', 400, 300), 'image')).toMatchObject({ width: 300, height: 400 });
  });

  it('that is HEIC is opened with libheif when the browser cannot', async () => {
    const preview = new Blob(['jpeg']);
    vi.stubGlobal('Worker', class {
      onmessage: (event: { data: WorkerResponse }) => void = () => {};
      postMessage(request: WorkerRequest) {
        expect(request.task).toBe('picture');
        this.onmessage({ data: { type: 'picture', width: 320, height: 120, preview } });
      }
      terminate() {}
    });
    const shown = vi.fn();
    expect(await inspectFile(await fixture('photo.heic'), 'image', shown)).toMatchObject({
      mimeType: 'image/heic', width: 320, height: 120,
    });
    expect(shown).toHaveBeenCalledWith(preview);
  });

  it('is refused when it is something else, or damaged', async () => {
    const refused = { name: 'UnreadableFileError' };
    const svg = new File(['<svg xmlns="http://www.w3.org/2000/svg"/>'], 'a.png', { type: 'image/png' });
    await expect(inspectFile(svg, 'image')).rejects.toMatchObject(refused);
    await expect(inspectFile(await fixture('still.tiff'), 'image')).rejects.toMatchObject(refused);
    await expect(inspectFile(pngFile('broken.png', 0, 0), 'image')).rejects.toMatchObject(refused);
  });
});
