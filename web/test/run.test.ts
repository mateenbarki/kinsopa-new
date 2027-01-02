/** The order of a publish, and what each destination ends up with. */
import { describe, expect, it, vi } from 'vitest';
import type { MediaLimitsDTO, PlatformKey } from '@kinsopa/shared';
import { ApiClientError } from '../src/lib/api';
import type { ConvertInput } from '../src/lib/media/convert';
import type { uploadFile } from '../src/lib/media/upload';
import { UnsupportedConversionError } from '../src/lib/media/worker/messages';
import { PublishRun, type MediaChoice, type PublishInput, type PublishMedia } from '../src/lib/publishing/run';
import type { PublishPostPayload } from '../src/lib/queries';
import { pngFacts, pngFile, post, variant, videoFacts, webmFacts } from './helpers';

const MB = 1024 * 1024;
const limits: MediaLimitsDTO = {
  maxUploadBytes: 250 * MB,
  serverRender: { maxBytes: 250 * MB, maxDurationSec: 600, maxEdge: 2560 },
};
type UploadInput = Parameters<typeof uploadFile>[0];
type Call = { method: string; path: string; body?: PublishPostPayload };

const clip = (facts = videoFacts(), fit: 'crop' | 'pad' | null = null): PublishMedia => ({
  source: 'local',
  fileName: 'clip.mp4',
  kind: 'video',
  fit,
  file: new File(['original'], 'clip.mp4', { type: facts.mimeType }),
  facts,
});
const png: PublishMedia = {
  source: 'local',
  fileName: 'photo.png',
  kind: 'image',
  fit: null,
  file: pngFile(),
  facts: pngFacts,
};

function setup(
  media: PublishMedia[],
  platforms: PlatformKey[],
  options: { postId?: string; encodes?: boolean } = {},
) {
  const events: string[] = [];
  const calls: Call[] = [];
  const dispose = vi.fn(async () => undefined);
  const uploads: UploadInput[] = [];
  const answers = {
    convert: async (_input: ConvertInput): Promise<void> => undefined,
    upload: async (_input: UploadInput): Promise<void> => undefined,
    publish: async (): Promise<void> => undefined,
    postStatus: 'draft' as 'draft' | 'queued',
  };
  const input: PublishInput = {
    workspaceId: 'w',
    postId: options.postId ?? null,
    postType: media[0]?.kind === 'image' ? 'image' : 'video',
    accounts: platforms.map((platform) => ({ id: platform, platform })),
    media,
    scheduled: false,
    payload: (files: Record<string, MediaChoice[]>) => ({
      postType: 'video',
      body: 'Hello',
      hashtags: [],
      targets: platforms.map((id) => ({
        socialAccountId: id,
        body: 'Hello',
        hashtags: [],
        media: files[id]!,
        options: {},
      })),
    }),
  };
  const run = new PublishRun(input, {
    limits: async () => limits,
    detect: async () => ({
      worker: true,
      decodeVideo: ['vp9', 'h264'],
      encodeH264: options.encodes ?? true,
      encodeAac: true,
    }),
    convert: async (request) => {
      events.push(`convert ${request.profile.mime}`);
      await answers.convert(request);
      request.signal.throwIfAborted();
      return { blob: new Blob(['converted'], { type: request.profile.mime }), dispose };
    },
    upload: async (request) => {
      events.push(`upload ${request.mimeType}`);
      uploads.push(request);
      request.ticket.assetId ??= `asset-${uploads.length}`;
      await answers.upload(request);
      request.onProgress(request.file.size);
      request.ticket.done = true;
      return request.ticket.assetId;
    },
    request: async (path, { method = 'GET', body } = {}) => {
      calls.push({ method, path, body: body as PublishPostPayload });
      if (path.endsWith('/publish')) {
        events.push('publish');
        await answers.publish();
      }
      return { post: post([variant('facebook')], { status: answers.postStatus }) } as never;
    },
  });
  /** What the publish request gave an account. */
  const sentTo = (id: string) =>
    calls
      .findLast((call) => call.path.endsWith('/publish'))!
      .body!.targets.find((target) => target.socialAccountId === id)!.media;
  return { run, events, calls, uploads, dispose, answers, sentTo };
}

describe('what is prepared and uploaded', () => {
  it('uploads one original for three platforms and converts nothing', async () => {
    const { run, events, uploads, sentTo } = setup([clip()], ['instagram', 'facebook', 'tiktok']);
    await run.start();
    expect(run.getState().stage).toBe('registered');
    expect(events).toEqual(['upload video/mp4', 'publish']);
    expect(await uploads[0]!.file.text()).toBe('original');
    for (const id of ['instagram', 'facebook', 'tiktok']) {
      expect(sentTo(id)).toEqual([{ assetId: 'asset-1', fit: null }]);
    }
  });

  it('gives Instagram a JPEG and Facebook the original PNG', async () => {
    const { run, uploads, sentTo } = setup([png], ['instagram', 'facebook']);
    await run.start();
    const assetOf = (mime: string) =>
      uploads.find((upload) => upload.mimeType === mime)!.ticket.assetId;
    expect(uploads).toHaveLength(2);
    expect(sentTo('instagram')[0]!.assetId).toBe(assetOf('image/jpeg'));
    expect(sentTo('facebook')[0]!.assetId).toBe(assetOf('image/png'));
  });

  it('converts once for everyone who needs the same file', async () => {
    const { run, events } = setup([clip(webmFacts())], ['facebook', 'instagram']);
    await run.start();
    expect(events).toEqual(['convert video/mp4', 'upload video/mp4', 'publish']);
  });

  it('uploads nothing until every file is ready', async () => {
    const { run, events } = setup([png, { ...png, fileName: 'second.png' }], ['instagram']);
    await run.start();
    expect(events.slice(0, 2)).toEqual(['convert image/jpeg', 'convert image/jpeg']);
    expect(events.slice(2)).toEqual(['upload image/jpeg', 'upload image/jpeg', 'publish']);
  });

  it('never uploads a stored file again', async () => {
    const stored: PublishMedia = {
      source: 'asset',
      fileName: 'Image',
      kind: 'image',
      fit: null,
      choiceFor: (accountId) => ({ assetId: `stored-for-${accountId}`, fit: null }),
    };
    const { run, events, sentTo } = setup([stored, png], ['facebook'], { postId: 'draft-1' });
    await run.start();
    expect(events).toEqual(['upload image/png', 'publish']);
    expect(sentTo('facebook').map((item) => item.assetId)).toEqual(['stored-for-facebook', 'asset-1']);
  });
});

describe('when something fails', () => {
  it('uploads nothing after a failed conversion, and can try again', async () => {
    const { run, events, answers, calls } = setup([clip(webmFacts())], ['instagram']);
    answers.convert = async () => {
      throw new Error('The decoder gave up.');
    };
    await run.start();
    expect(run.getState().failure).toMatchObject({ action: 'retry' });
    expect(run.getState().failure!.message).toContain('The decoder gave up.');
    expect(events).toEqual(['convert video/mp4']);
    expect(calls).toEqual([]);

    answers.convert = async () => undefined;
    await run.start();
    expect(run.getState().stage).toBe('registered');
  });

  it('continues a failed upload without converting or starting it again', async () => {
    const { run, events, answers, uploads, calls } = setup([clip(webmFacts())], ['instagram']);
    answers.upload = async () => {
      throw new ApiClientError(0, 'network_error', 'The upload was interrupted.');
    };
    await run.start();
    expect(run.getState()).toMatchObject({ stage: 'uploading', failure: { action: 'retry' } });

    answers.upload = async () => undefined;
    await run.start();
    expect(events.filter((event) => event.startsWith('convert'))).toHaveLength(1);
    expect(uploads[1]!.ticket).toBe(uploads[0]!.ticket);
    expect(calls.filter((call) => call.path.endsWith('/posts'))).toHaveLength(1);
  });

  it('does not create the post twice when queueing it fails', async () => {
    const { run, answers, calls } = setup([clip()], ['facebook']);
    answers.publish = async () => {
      throw new ApiClientError(503, 'unavailable', 'Try again.');
    };
    await run.start();
    expect(run.getState().failure).not.toBeNull();
    answers.publish = async () => undefined;
    await run.start();
    expect(run.getState().stage).toBe('registered');
    expect(calls.filter((call) => call.method === 'POST' && call.path.endsWith('/posts'))).toHaveLength(1);
  });

  it('believes the server when the answer got lost but the post was queued', async () => {
    const { run, answers } = setup([clip()], ['facebook']);
    answers.postStatus = 'queued';
    answers.publish = async () => {
      throw new ApiClientError(0, 'timeout', 'No answer.');
    };
    await run.start();
    expect(run.getState()).toMatchObject({ stage: 'registered', failure: null });
  });
});

describe('when this browser cannot convert', () => {
  it('asks before anything incompatible leaves the device', async () => {
    const { run, events, uploads, sentTo } = setup(
      [clip(webmFacts({ width: 1920, height: 1080 }))],
      ['instagram', 'tiktok'],
      { encodes: false },
    );
    await run.start();
    expect(run.getState().failure!.action).toBe('server');
    expect(events).toEqual([]);

    await run.start({ convertOnServer: true });
    expect(events).toEqual(['upload video/webm', 'publish']);
    expect(uploads).toHaveLength(1);
    expect(sentTo('instagram')).toEqual(sentTo('tiktok'));
  });

  it('takes the same way out when the conversion itself finds out', async () => {
    const { run, answers, events } = setup([clip(webmFacts())], ['instagram']);
    answers.convert = async () => {
      throw new UnsupportedConversionError('No decoder.');
    };
    await run.start();
    expect(run.getState().failure!.action).toBe('server');
    expect(events).toEqual(['convert video/mp4']);
  });

  it('explains, rather than offers, what the server cannot do either', async () => {
    const { run, events } = setup([clip(webmFacts({ durationSec: 850 }))], ['instagram'], {
      encodes: false,
    });
    await run.start();
    expect(run.getState().failure).toMatchObject({ action: 'none' });
    expect(run.getState().failure!.message).toContain('10 minutes');
    expect(events).toEqual([]);
  });
});

describe('cancelling', () => {
  it('stops a conversion and frees what was made', async () => {
    const { run, events, answers, dispose, calls } = setup([png, clip(webmFacts())].slice(0, 1).concat(png), ['instagram']);
    let started = 0;
    answers.convert = ({ signal }) => {
      started += 1;
      if (started === 1) return Promise.resolve();
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
    };
    const working = run.start();
    await vi.waitFor(() => expect(started).toBe(2));
    await run.cancel();
    await working;
    expect(run.getState().stage).toBe('cancelled');
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(events.some((event) => event.startsWith('upload'))).toBe(false);
    expect(calls).toEqual([]);
  });

  it('removes what was already uploaded', async () => {
    const { run, answers, calls } = setup([png], ['instagram', 'facebook']);
    let count = 0;
    answers.upload = ({ signal }) => {
      count += 1;
      if (count === 1) return Promise.resolve();
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
    };
    const working = run.start();
    await vi.waitFor(() => expect(count).toBe(2));
    await run.cancel();
    await working;
    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      'DELETE /v1/workspaces/w/media/asset-1',
      'DELETE /v1/workspaces/w/media/asset-2',
    ]);
  });

  it('is no longer possible once the server has the post', async () => {
    const { run, calls } = setup([clip()], ['facebook']);
    await run.start();
    await run.cancel();
    expect(run.getState().stage).toBe('registered');
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false);
  });
});
