/** The order of a publish, and what each destination ends up with. */
import { describe, expect, it, vi } from 'vitest';
import type { MediaFacts, MediaLimitsDTO, PlatformKey } from '@kinsopa/shared';
import { ApiClientError } from '../src/lib/api';
import type { ConvertInput } from '../src/lib/media/convert';
import type { uploadFile } from '../src/lib/media/upload';
import { UnsupportedConversionError } from '../src/lib/media/worker/messages';
import { PublishRun, type MediaChoice, type PublishInput, type PublishMedia } from '../src/lib/publishing/run';
import { preparationFor } from '../src/lib/publishing/prepare';
import type { PublishPostPayload } from '../src/lib/queries';
import { pngFacts, pngFile, post, variant, videoFacts, webmFacts } from './helpers';

const MB = 1024 * 1024;
const limits: MediaLimitsDTO = { maxUploadBytes: 250 * MB };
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

const stored = (kind: 'image' | 'video', idFor: (accountId: string) => string): PublishMedia => ({
  source: 'asset',
  fileName: kind === 'image' ? 'Image' : 'Video',
  kind,
  fit: null,
  choiceFor: (accountId) => ({ assetId: idFor(accountId), fit: null }),
});
const jpegFacts: MediaFacts = { ...pngFacts, mimeType: 'image/jpeg' };

function setup(
  media: PublishMedia[],
  platforms: PlatformKey[],
  options: {
    postId?: string;
    encodes?: boolean;
    /** What the server finds in a stored file, by asset id. */
    onServer?: Record<string, MediaFacts>;
    then?: PublishInput['then'];
  } = {},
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
    /** What a conversion turns out to have made; right unless a test says otherwise. */
    made: {} as Partial<MediaFacts>,
  };
  const input: PublishInput = {
    workspaceId: 'w',
    postId: options.postId ?? null,
    postType: media[0]?.kind === 'image' ? 'image' : 'video',
    accounts: platforms.map((platform) => ({ id: platform, platform })),
    media,
    scheduled: false,
    then: options.then ?? { kind: 'publish', payload: (files: Record<string, MediaChoice[]>) => ({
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
    }) },
  };
  let converting: ConvertInput | null = null;
  const downloaded = vi.fn(async () => undefined);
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
      converting = request;
      await answers.convert(request);
      request.signal.throwIfAborted();
      return { blob: new Blob(['converted'], { type: request.profile.mime }), dispose };
    },
    inspect: async (file) => {
      const { facts, profile } = converting!;
      const made: MediaFacts = profile.kind === 'image' ? facts : videoFacts({ fps: profile.fps ?? facts.fps });
      return { ...made, mimeType: profile.mime, width: profile.width, height: profile.height, sizeBytes: file.size, ...answers.made };
    },
    stored: async (assetId) => {
      calls.push({ method: 'GET', path: `source ${assetId}` });
      const facts = options.onServer?.[assetId] ?? (media[0]?.kind === 'image' ? jpegFacts : videoFacts());
      return { assetId, fileName: 'stored', facts, url: `https://api.test/${assetId}` };
    },
    download: async (request) => {
      events.push(`download ${request.url}`);
      request.onProgress(request.sizeBytes);
      return { file: new File(['stored'], request.fileName, { type: request.mimeType }), dispose: downloaded };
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
  return { run, events, calls, uploads, dispose, downloaded, answers, sentTo };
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

  it('never fetches or uploads a stored file that is fine as it is', async () => {
    const { run, events, sentTo } = setup(
      [stored('image', (account) => `stored-for-${account}`), png],
      ['facebook'],
      { postId: 'draft-1' },
    );
    await run.start();
    expect(events).toEqual(['upload image/png', 'publish']);
    expect(sentTo('facebook').map((item) => item.assetId)).toEqual(['stored-for-facebook', 'asset-1']);
  });

  it('asks nothing about files for a text post', async () => {
    const { run, events } = setup([], ['facebook']);
    await run.start();
    expect(events).toEqual(['publish']);
  });
});

describe('a stored file a platform would refuse', () => {
  const onServer = { old: pngFacts };

  it('is fetched, converted here and stored again beside the original', async () => {
    const { run, events, sentTo, calls, downloaded } = setup(
      [stored('image', () => 'old')],
      ['instagram', 'facebook'],
      { postId: 'draft-1', onServer },
    );
    await run.start();
    expect(events).toEqual([
      'download https://api.test/old',
      'convert image/jpeg',
      'upload image/jpeg',
      'publish',
    ]);
    expect(sentTo('instagram')).toEqual([{ assetId: 'asset-1', fit: null }]);
    expect(sentTo('facebook')).toEqual([{ assetId: 'old', fit: null }]);
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false);
    expect(downloaded).toHaveBeenCalledTimes(1);
  });

  it('goes back into the post that was waiting for it, which is then sent again', async () => {
    const failed = post(
      [
        variant('instagram', {
          socialAccountId: 'instagram', status: 'failed', errorCode: 'preparation_required', needsPreparation: true,
          media: [{ id: 'old', assetId: 'old', kind: 'image', mimeType: 'image/png', sizeBytes: 64, width: 1600, height: 1200, durationSec: null }],
        }),
        variant('facebook', { status: 'failed', errorCode: '100' }),
        variant('tiktok', { status: 'published' }),
      ],
      { postType: 'image' },
    );
    const input = preparationFor(failed, failed.variants)!;
    expect(input.accounts).toEqual([{ id: 'instagram', platform: 'instagram' }]);
    const { run, calls, events } = setup(input.media, ['instagram'], {
      postId: 'post-1', onServer,
      then: input.then,
    });
    await run.start();
    expect(run.getState()).toMatchObject({ stage: 'registered', postId: 'post-1' });
    expect(events).not.toContain('publish');
    expect(calls.filter((call) => call.method !== 'GET').map(({ method, path, body }) => [method, path, body])).toEqual([
      ['PUT', '/v1/workspaces/w/posts/post-1/targets/variant-instagram/media', { media: [{ assetId: 'asset-1', fit: null }] }],
      ['POST', '/v1/workspaces/w/posts/post-1/retry', { variantIds: ['variant-instagram', 'variant-facebook'] }],
    ]);
  });

  it('is left alone when no target needs it', () => {
    const fine = post([variant('facebook', { status: 'failed' })]);
    expect(preparationFor(fine, fine.variants)).toBeNull();
  });

  it('stays where it is when this browser cannot convert it', async () => {
    const { run, events } = setup([stored('video', () => 'old')], ['instagram'], {
      encodes: false, postId: 'draft-1', onServer: { old: webmFacts() },
    });
    await run.start();
    expect(run.getState().failure!.action).toBe('none');
    expect(events).toEqual([]);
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

describe('what is checked before and after an upload', () => {
  it('does not upload a conversion that came out wrong', async () => {
    const { run, events, answers, dispose } = setup([clip(webmFacts())], ['instagram']);
    answers.made = { videoCodec: 'vp9' };
    await run.start();
    expect(run.getState().failure).toMatchObject({ action: 'retry' });
    expect(run.getState().failure!.message).toContain('not what Instagram takes');
    expect(events).toEqual(['convert video/mp4']);
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it('converts an original after all when the server finds more wrong with it', async () => {
    // The page could not tell the frame rate; the server can.
    const { run, events, calls, sentTo } = setup([clip(videoFacts({ fps: null }))], ['instagram'], {
      onServer: { 'asset-1': videoFacts({ fps: 120 }) },
    });
    await run.start();
    expect(run.getState().stage).toBe('registered');
    expect(events).toEqual(['upload video/mp4', 'convert video/mp4', 'upload video/mp4', 'publish']);
    expect(calls.find((call) => call.method === 'DELETE')!.path).toContain('/media/asset-1');
    expect(sentTo('instagram')[0]!.assetId).toBe('asset-2');
  });
});

describe('when this browser cannot convert', () => {
  const nothingLeft = ({ events, calls }: Pick<ReturnType<typeof setup>, 'events' | 'calls'>) => {
    expect(events.some((event) => event.startsWith('upload'))).toBe(false);
    expect(calls.filter((call) => call.method !== 'GET')).toEqual([]);
  };

  it('says what is wrong and what to do, and lets nothing leave the device', async () => {
    const attempt = setup([clip(webmFacts())], ['instagram', 'tiktok'], { encodes: false });
    await attempt.run.start();
    const { action, message } = attempt.run.getState().failure!;
    expect(action).toBe('none');
    expect(message).toContain('clip.mp4 has to be converted for Instagram');
    expect(message).toContain('cannot create H.264 video');
    expect(message).toContain('Nothing was uploaded.');
    expect(message).toContain('H.264 MP4');
    expect(message).not.toMatch(/server/i);
    nothingLeft(attempt);

    // Asking again does not find another way either.
    await attempt.run.start();
    expect(attempt.run.getState().failure!.action).toBe('none');
    nothingLeft(attempt);
  });

  it('says the same when only the conversion itself finds out', async () => {
    const attempt = setup([png, clip(webmFacts())].slice(1), ['instagram']);
    attempt.answers.convert = async () => {
      throw new UnsupportedConversionError('This browser cannot read its audio.');
    };
    await attempt.run.start();
    expect(attempt.run.getState().failure).toMatchObject({ action: 'none' });
    expect(attempt.run.getState().failure!.message).toContain('cannot read its audio');
    nothingLeft(attempt);
  });

  it('does not send the files that were fine either', async () => {
    const attempt = setup([png, { ...png, fileName: 'second.png' }], ['instagram', 'facebook']);
    let count = 0;
    attempt.answers.convert = async () => {
      count += 1;
      if (count === 2) throw new UnsupportedConversionError('This picture is too large.');
    };
    await attempt.run.start();
    expect(attempt.run.getState().failure!.message).toContain('second.png');
    nothingLeft(attempt);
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
