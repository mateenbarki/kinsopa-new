/** Multipart uploads from the browser's side: parts, retries and continuing. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { UploadSessionDTO } from '@kinsopa/shared';
import { ApiClientError } from '../src/lib/api';
import { uploadFile, type UploadTicket } from '../src/lib/media/upload';

const PART = 4;
const sent: { url: string; body: string }[] = [];
let statusFor: (url: string) => number;

class FakeXhr {
  upload: { onprogress?: (event: { lengthComputable: boolean; loaded: number }) => void } = {};
  status = 0;
  onload = () => {};
  onerror = () => {};
  onabort = () => {};
  private url = '';
  private stopped = false;
  open(_method: string, url: string) {
    this.url = url;
  }
  setRequestHeader() {}
  abort() {
    this.stopped = true;
    this.onabort();
  }
  async send(blob: Blob) {
    const body = await blob.text();
    if (this.stopped) return;
    this.upload.onprogress?.({ lengthComputable: true, loaded: blob.size });
    this.status = statusFor(this.url);
    if (this.status === 0) return this.onerror();
    if (this.status < 300) sent.push({ url: this.url, body });
    this.onload();
  }
}

const session = (parts: number[], assetId = 'asset-1'): UploadSessionDTO => ({
  assetId,
  partSize: PART,
  parts: parts.map((index) => ({ index, url: `https://api.test/part-${index}` })),
  expiresAt: '',
});

beforeEach(() => {
  sent.length = 0;
  statusFor = () => 200;
  vi.stubGlobal('XMLHttpRequest', FakeXhr);
  // The waits between attempts are not what is being tested.
  vi.stubGlobal('setTimeout', (work: () => void) => queueMicrotask(work) as never);
});

function start(ticket: UploadTicket, answer: (path: string) => unknown, signal = new AbortController().signal) {
  const paths: string[] = [];
  const progress: number[] = [];
  const done = uploadFile({
    request: async (path, options) => {
      const call = `${options?.method ?? 'GET'} ${path.replace('/v1/workspaces/w/media', '')}`;
      paths.push(call);
      return answer(call) as never;
    },
    workspaceId: 'w',
    file: new Blob(['abcdefghij']),
    fileName: 'clip.mp4',
    mimeType: 'video/mp4',
    kind: 'video',
    ticket,
    onProgress: (bytes) => progress.push(bytes),
    signal,
  });
  return { done, paths, progress };
}

describe('uploadFile', () => {
  it('sends each part once and reports real bytes', async () => {
    const ticket = { assetId: null, done: false };
    const { done, paths, progress } = start(ticket, () => session([1, 2, 3]));
    expect(await done).toBe('asset-1');
    expect(sent.map((part) => part.body)).toEqual(['abcd', 'efgh', 'ij']);
    expect(paths).toEqual(['POST ', 'POST /asset-1/complete']);
    expect(progress.at(-1)).toBe(10);
    expect(progress).toEqual([...progress].sort((a, b) => a - b));
    expect(ticket).toEqual({ assetId: 'asset-1', done: true });
  });

  it('tries a part again after a server error, without counting it twice', async () => {
    let failures = 2;
    statusFor = (url) => (url.endsWith('part-2') && failures-- > 0 ? 503 : 200);
    const { done, progress } = start({ assetId: null, done: false }, () => session([1, 2, 3]));
    await done;
    expect(sent).toHaveLength(3);
    expect(Math.max(...progress)).toBe(10);
  });

  it('does not repeat a request the server refused', async () => {
    let attempts = 0;
    statusFor = () => {
      attempts += 1;
      return 403;
    };
    await expect(start({ assetId: null, done: false }, () => session([1])).done).rejects.toMatchObject({
      status: 403,
    });
    expect(attempts).toBe(1);
  });

  it('continues an interrupted upload with the missing parts only', async () => {
    const { done, paths, progress } = start({ assetId: 'asset-1', done: false }, () => session([3]));
    await done;
    expect(paths[0]).toBe('GET /asset-1/upload');
    expect(sent.map((part) => part.body)).toEqual(['ij']);
    expect(progress[0]).toBe(8);
  });

  it('starts over when the old upload has expired', async () => {
    const ticket = { assetId: 'old', done: false };
    const { done } = start(ticket, (call) => {
      if (call === 'GET /old/upload') throw new ApiClientError(400, 'bad_request', 'Expired.');
      return session([1, 2, 3], 'new');
    });
    expect(await done).toBe('new');
    expect(ticket.assetId).toBe('new');
  });

  it('asks again when storage could not be checked', async () => {
    let checks = 0;
    const { done } = start({ assetId: null, done: false }, (call) => {
      if (call.endsWith('/complete') && (checks += 1) < 3) {
        throw new ApiClientError(503, 'media_storage_unavailable', 'Later.');
      }
      return session([1, 2, 3]);
    });
    await done;
    expect(checks).toBe(3);
    expect(sent).toHaveLength(3);
  });

  it('stops at once when it is cancelled', async () => {
    const controller = new AbortController();
    const { done, paths } = start(
      { assetId: null, done: false },
      () => {
        queueMicrotask(() => controller.abort());
        return session([1, 2, 3]);
      },
      controller.signal,
    );
    await expect(done).rejects.toMatchObject({ code: 'aborted' });
    expect(paths).toEqual(['POST ']);
  });
});
