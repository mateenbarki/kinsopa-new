/**
 * Conversion: where it runs, what it loads and what it makes.
 *
 * Pictures and encoding need a real browser and are checked there. What can run here
 * does: moving an index and re-wrapping streams use the real code and the real
 * Mediabunny on real files.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  planMedia,
  readVideoHeader,
  type ImageProfile,
  type MediaFacts,
  type VideoProfile,
} from '@kinsopa/shared';
import { convertFile } from '../src/lib/media/convert';
import { blobReader, inspectFile } from '../src/lib/media/files';
import { convertVideo } from '../src/lib/media/worker/convertVideo';
import { drawImage, placeImage } from '../src/lib/media/worker/drawImage';
import type { WorkerRequest, WorkerResponse } from '../src/lib/media/worker/messages';
import { moveIndexFirst } from '../src/lib/media/worker/moveIndex';
import { phoneVideo, pngFacts, pngFile, screenRecording, videoFacts } from './helpers';

const headerOf = (blob: Blob) => readVideoHeader(blobReader(blob), blob.size);
const profileFor = (facts: MediaFacts) =>
  planMedia({ facts, platform: 'instagram', postType: facts.kind }).profile!;

describe('moving the index of a phone video', () => {
  it('is all that video needs, and keeps every byte of its media', async () => {
    const file = phoneVideo();
    const facts = await inspectFile(file, 'video');
    expect(facts).toMatchObject({ mimeType: 'video/quicktime', indexFirst: false, videoCodec: 'h264' });
    expect(profileFor(facts)).toMatchObject({ operation: 'index', video: 'copy', audio: 'copy' });

    const moved = await moveIndexFirst(file, 'video/quicktime');
    expect(moved.size).toBe(file.size);
    expect(await headerOf(moved)).toEqual({ ...(await headerOf(file)), moovFirst: true });
    expect(await moveIndexFirst(moved, 'video/quicktime')).toBe(moved);
  });

  it('leaves a file that plays the same', async () => {
    const { ALL_FORMATS, BlobSource, EncodedPacketSink, Input } = await import('mediabunny');
    const packets = async (blob: Blob) => {
      const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
      const sums: string[] = [];
      for (const track of await input.getTracks()) {
        for await (const packet of new EncodedPacketSink(track as never).packets()) {
          sums.push(`${packet.timestamp.toFixed(3)}:${packet.data.reduce((a, b) => (a * 31 + b) | 0, 7)}`);
        }
      }
      return sums;
    };
    const before = await packets(phoneVideo());
    expect(before.length).toBeGreaterThan(40);
    expect(await packets(await moveIndexFirst(phoneVideo(), 'video/quicktime'))).toEqual(before);
  });
});

describe('re-wrapping with Mediabunny', () => {
  it('puts a recording into an MP4 without encoding it', async () => {
    const file = screenRecording();
    const facts = await inspectFile(file, 'video');
    const profile = profileFor(facts) as VideoProfile;
    expect(profile).toMatchObject({ operation: 'remux', video: 'copy', audio: 'copy' });

    const progress: number[] = [];
    const result = await convertVideo({
      file,
      facts,
      profile,
      tempName: 'test.mp4',
      onProgress: (value) => progress.push(value),
    });
    expect(await headerOf(result)).toMatchObject({
      mimeType: 'video/mp4',
      width: 96,
      height: 160,
      videoCodec: 'h264',
      audioCodec: 'aac',
      moovFirst: true,
      fragmented: false,
    });
    expect(progress.length).toBeGreaterThan(0);
    expect(progress.every((value) => value >= 0 && value <= 1)).toBe(true);
  });

  it('reports an encode this environment has no codec for as unsupported', async () => {
    const facts = videoFacts({ videoCodec: 'vp8' });
    const profile = { ...profileFor(facts), width: 96, height: 160 } as VideoProfile;
    await expect(
      convertVideo({ file: screenRecording(), facts, profile, tempName: 't', onProgress: () => {} }),
    ).rejects.toMatchObject({ name: 'UnsupportedConversionError' });
  });
});

describe('drawing a picture', () => {
  const profile: ImageProfile = {
    kind: 'image', mime: 'image/jpeg', width: 400, height: 500, mode: null, background: '#ffffff', maxBytes: 100,
  };

  it('fills, fits or keeps the frame', () => {
    const source = { width: 800, height: 400 };
    expect(placeImage(source, { ...profile, mode: 'crop' })).toEqual({ x: -300, y: 0, width: 1000, height: 500 });
    expect(placeImage(source, { ...profile, mode: 'pad' })).toEqual({ x: 0, y: 150, width: 400, height: 200 });
    expect(placeImage(source, profile)).toEqual({ x: 0, y: 0, width: 400, height: 500 });
  });

  const surface = (sizes: number[], corner = 255) => {
    const steps: string[] = [];
    const qualities: number[] = [];
    const context = {
      set fillStyle(value: string) { steps.push(`colour ${value}`); },
      fillRect: () => steps.push('background'),
      drawImage: () => steps.push('picture'),
      getImageData: () => ({ data: [0, 0, 0, corner] }),
    } as unknown as CanvasRenderingContext2D;
    const toJpeg = async (quality: number) => {
      qualities.push(quality);
      return new Blob([new Uint8Array(sizes[qualities.length - 1]!)], { type: 'image/jpeg' });
    };
    return { steps, qualities, create: () => ({ context, toJpeg }) };
  };
  beforeEach(() => {
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 800, height: 1000, close: vi.fn() })));
  });

  it('lays the picture over white and gives up quality only to fit the limit', async () => {
    const small = surface([90]);
    await drawImage(new Blob(), 'image/png', profile, small.create);
    expect(small.steps).toEqual(['colour #ffffff', 'background', 'picture']);
    expect(small.qualities).toEqual([0.95]);

    const large = surface([300, 150, 99]);
    expect((await drawImage(new Blob(), 'image/png', profile, large.create)).size).toBe(99);
    expect(large.qualities).toHaveLength(3);
  });

  it('does not pass on the blank picture of a canvas that was too large', async () => {
    await expect(drawImage(new Blob(), 'image/png', profile, surface([10], 0).create)).rejects.toMatchObject({
      name: 'UnsupportedConversionError',
    });
  });
});

describe('the worker', () => {
  const loaded = { library: false };
  const posted: WorkerResponse[] = [];
  let handler: (event: { data: WorkerRequest }) => void;

  beforeEach(async () => {
    vi.resetModules();
    loaded.library = false;
    vi.doMock('../src/lib/media/worker/convertVideo', () => {
      loaded.library = true;
      return { convertVideo: async () => new Blob(['mp4']) };
    });
    posted.length = 0;
    vi.stubGlobal('postMessage', (message: WorkerResponse) => posted.push(message));
    await import('../src/lib/media/worker/convert.worker');
    handler = self.onmessage as never;
  });
  afterEach(() => {
    vi.doUnmock('../src/lib/media/worker/convertVideo');
    self.onmessage = null;
  });
  const ask = async (file: File, facts: MediaFacts) => {
    handler({ data: { task: 'convert', file, facts, profile: profileFor(facts), tempName: 't' } });
    await vi.waitFor(() => expect(posted.length).toBeGreaterThan(0));
    return posted.at(-1)!;
  };

  it('says what is in a video, with Mediabunny', async () => {
    handler({ data: { task: 'video', file: phoneVideo() } });
    await vi.waitFor(() => expect(posted.length).toBeGreaterThan(0));
    expect(posted[0]).toMatchObject({
      type: 'video',
      facts: { mimeType: 'video/quicktime', videoCodec: 'h264', audioCodec: 'aac', width: 96, height: 160 },
    });
    expect(loaded.library).toBe(false);
  });

  it('loads the conversion for a video that needs it', async () => {
    const file = screenRecording();
    expect(await ask(file, await inspectFile(file, 'video'))).toMatchObject({ type: 'done' });
    expect(loaded.library).toBe(true);
  });

  it('does not load it to move an index or to convert a picture', async () => {
    const file = phoneVideo();
    expect(await ask(file, await inspectFile(file, 'video'))).toMatchObject({ type: 'done' });
    posted.length = 0;
    // There is no OffscreenCanvas here, which the worker reports instead of failing.
    expect(await ask(pngFile(), pngFacts)).toMatchObject({ type: 'error', unsupported: true });
    expect(loaded.library).toBe(false);
  });
});

describe('convertFile', () => {
  const workers: FakeWorker[] = [];
  class FakeWorker {
    onmessage: (event: { data: WorkerResponse }) => void = () => {};
    onerror = () => {};
    terminated = false;
    request?: WorkerRequest;
    constructor() {
      workers.push(this);
    }
    postMessage(request: WorkerRequest) {
      this.request = request;
    }
    terminate() {
      this.terminated = true;
    }
  }
  const facts = videoFacts({ mimeType: 'video/webm', videoCodec: 'vp9' });
  const begin = async () => {
    workers.length = 0;
    vi.stubGlobal('Worker', FakeWorker);
    const controller = new AbortController();
    const progress: (number | null)[] = [];
    const result = convertFile({
      file: new File(['x'], 'clip.webm'),
      facts,
      profile: profileFor(facts),
      signal: controller.signal,
      onProgress: (value) => progress.push(value),
    });
    result.catch(() => undefined);
    await vi.waitFor(() => expect(workers[0]?.request).toBeDefined());
    return { controller, progress, result, worker: workers[0]! };
  };

  it('runs in a worker of its own and passes its progress on', async () => {
    const { worker, progress, result } = await begin();
    worker.onmessage({ data: { type: 'progress', value: 0.4 } });
    worker.onmessage({ data: { type: 'done', blob: new Blob(['mp4']) } });
    expect(await (await result).blob.text()).toBe('mp4');
    expect(progress).toEqual([0.4]);
    expect(worker.terminated).toBe(true);
  });

  it('stops the worker the moment it is cancelled', async () => {
    const { worker, controller, result } = await begin();
    controller.abort();
    await expect(result).rejects.toMatchObject({ name: 'AbortError' });
    expect(worker.terminated).toBe(true);
  });

  it('treats a worker that dies as something this browser cannot do', async () => {
    const { worker, result } = await begin();
    worker.onerror();
    await expect(result).rejects.toMatchObject({ name: 'UnsupportedConversionError' });
  });
});
