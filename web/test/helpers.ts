import type { MediaFacts, PostDTO, PostVariantDTO, SocialAccountDTO } from '@kinsopa/shared';
import { describeVideo } from '../src/lib/media/worker/describeVideo';
import type { WorkerRequest, WorkerResponse } from '../src/lib/media/worker/messages';
import phoneUrl from './fixtures/phone.mov?url&inline';
import recordingUrl from './fixtures/recording.mkv?url&inline';

const MB = 1024 * 1024;

function fromDataUrl(url: string, name: string, type: string): File {
  const bytes = Uint8Array.from(atob(url.split(',')[1]!), (char) => char.charCodeAt(0));
  return new File([bytes], name, { type });
}

/** H.264 and AAC in a MOV whose index comes last, as a phone writes it. */
export const phoneVideo = () => fromDataUrl(phoneUrl, 'phone.mov', 'video/quicktime');
/** The same streams in a container no platform but TikTok's WebM cousin takes. */
export const screenRecording = () => fromDataUrl(recordingUrl, 'recording.mkv', 'video/x-matroska');

/** The worker's own inspection of a video, without a thread of its own. Does nothing else. */
export class InspectionWorker {
  static tasks: WorkerRequest['task'][] = [];
  onmessage: (event: { data: WorkerResponse }) => void = () => {};
  onerror = () => {};
  postMessage(request: WorkerRequest) {
    InspectionWorker.tasks.push(request.task);
    if (request.task !== 'video') return this.onerror();
    void describeVideo(request.file).then(
      (facts) => this.onmessage({ data: { type: 'video', facts } }),
      (error: Error) => this.onmessage({ data: { type: 'error', unsupported: false, message: error.message } }),
    );
  }
  terminate() {}
}

/** A real PNG header for any size; the pixels are never decoded in these tests. */
export function pngFile(name = 'photo.png', width = 1600, height = 1200): File {
  const bytes = new Uint8Array(64);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return new File([bytes], name, { type: 'image/png' });
}

export const videoFacts = (overrides: Partial<MediaFacts> = {}): MediaFacts => ({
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
  fps: 30,
  indexFirst: true,
  fragmented: false,
  ...overrides,
});
export const webmFacts = (overrides: Partial<MediaFacts> = {}) =>
  videoFacts({ mimeType: 'video/webm', videoCodec: 'vp9', audioCodec: 'opus', indexFirst: null, ...overrides });
export const pngFacts: MediaFacts = {
  kind: 'image',
  mimeType: 'image/png',
  sizeBytes: 64,
  width: 1600,
  height: 1200,
};

export const account = (platform: string): SocialAccountDTO => ({
  id: `${platform}-1`,
  platform,
  displayName: `${platform} account`,
  externalId: platform,
  avatarUrl: null,
  status: 'connected',
  tokenExpiresAt: null,
  lastCheckedAt: null,
  createdAt: '2027-01-01T00:00:00Z',
});

export const variant = (
  platform: string,
  overrides: Partial<PostVariantDTO> = {},
): PostVariantDTO => ({
  id: `variant-${platform}`,
  socialAccountId: `${platform}-1`,
  platform,
  accountName: `${platform} account`,
  avatarUrl: null,
  isOriginal: false,
  customized: false,
  body: 'Hello',
  hashtags: [],
  linkUrl: null,
  altText: null,
  media: [],
  options: {},
  status: 'queued',
  remoteUrl: null,
  errorCode: null,
  errorMessage: null,
  statusDetail: null,
  attempts: 0,
  needsPreparation: false,
  ...overrides,
});

export const post = (variants: PostVariantDTO[], overrides: Partial<PostDTO> = {}): PostDTO => ({
  id: 'post-1',
  workspaceId: 'workspace-1',
  body: 'Hello',
  hashtags: [],
  postType: 'video',
  status: 'queued',
  createdAt: '2027-01-01T00:00:00Z',
  updatedAt: '2027-01-01T00:00:00Z',
  publishedAt: null,
  scheduledAt: null,
  timeZone: null,
  variants,
  localMedia: [],
  ...overrides,
});
