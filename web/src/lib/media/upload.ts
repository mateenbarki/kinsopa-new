import type { MediaAssetDTO, UploadSessionDTO } from '@kinsopa/shared';
import { API_BASE, ApiClientError, type RequestOptions } from '../api';

export type ApiRequest = <T>(path: string, options?: RequestOptions) => Promise<T>;

/**
 * What is known about one file's upload. Kept by the caller, so trying again after a
 * failure continues the same upload instead of starting a second one.
 */
export interface UploadTicket {
  assetId: string | null;
  done: boolean;
}

/** Waits between attempts at the same request. */
const RETRY_DELAYS_MS = [1000, 3000, 8000];
/** Completing reads the file back from storage, which takes longer than a request. */
const COMPLETE_TIMEOUT_MS = 120_000;

function absoluteUploadUrl(url: string): string {
  if (/^https?:\/\//i.test(url)) return url;
  if (url.startsWith('/api/')) return url;
  return `${API_BASE}${url.startsWith('/') ? url : `/${url}`}`;
}

export const isAbort = (error: unknown): boolean =>
  (error instanceof DOMException && error.name === 'AbortError') ||
  (error instanceof ApiClientError && error.code === 'aborted');

/** Worth another attempt: nobody answered, or the server asked for patience. */
function isTemporary(error: unknown): boolean {
  if (isAbort(error) || !(error instanceof ApiClientError)) return false;
  return error.status === 0 || error.status === 408 || error.status === 429 || error.status >= 500;
}

function pause(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(new DOMException('The upload was cancelled.', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', stop);
      resolve();
    }, milliseconds);
    signal.addEventListener('abort', stop, { once: true });
    if (signal.aborted) stop();
  });
}

async function withRetries<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  for (const delay of RETRY_DELAYS_MS) {
    try {
      return await work();
    } catch (error) {
      if (!isTemporary(error)) throw error;
      await pause(delay, signal);
    }
  }
  return work();
}

/** PUTs one part to its signed URL, reporting bytes as they leave the browser. */
function putPart(
  url: string,
  blob: Blob,
  onProgress: (loaded: number) => void,
  signal: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const cancel = () => xhr.abort();
    const settle = (finish: () => void) => {
      signal.removeEventListener('abort', cancel);
      finish();
    };
    xhr.open('PUT', absoluteUploadUrl(url));
    xhr.setRequestHeader('content-type', 'application/octet-stream');
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(Math.min(event.loaded, blob.size));
    };
    xhr.onload = () =>
      settle(() => {
        if (xhr.status >= 200 && xhr.status < 300) {
          onProgress(blob.size);
          resolve();
        } else {
          reject(new ApiClientError(xhr.status, 'upload_failed', 'Storage did not accept the upload.'));
        }
      });
    xhr.onerror = () =>
      settle(() => reject(new ApiClientError(0, 'network_error', 'The upload was interrupted. Check your connection.')));
    xhr.onabort = () =>
      settle(() => reject(new ApiClientError(0, 'aborted', 'The upload was cancelled.')));
    if (signal.aborted) {
      reject(new ApiClientError(0, 'aborted', 'The upload was cancelled.'));
      return;
    }
    signal.addEventListener('abort', cancel, { once: true });
    xhr.send(blob);
  });
}

/**
 * Uploads one finished file: the API signs a session, the browser PUTs each part, and
 * the API then reads the result back and checks it. A failed part is tried again, and
 * an upload that already has a ticket continues with only the parts that are missing.
 */
export async function uploadFile(input: {
  request: ApiRequest;
  workspaceId: string;
  file: Blob;
  fileName: string;
  mimeType: string;
  kind: 'image' | 'video';
  ticket: UploadTicket;
  /** Bytes that have really left the browser. */
  onProgress: (sentBytes: number) => void;
  signal: AbortSignal;
}): Promise<string> {
  const { request, file, ticket, signal } = input;
  const base = `/v1/workspaces/${input.workspaceId}/media`;

  const start = () =>
    request<UploadSessionDTO>(base, {
      method: 'POST',
      signal,
      body: {
        fileName: input.fileName || 'upload',
        mimeType: input.mimeType,
        sizeBytes: file.size,
        kind: input.kind,
      },
    });
  const resume = async (assetId: string): Promise<UploadSessionDTO> => {
    try {
      return await request<UploadSessionDTO>(`${base}/${assetId}/upload`, { signal });
    } catch (error) {
      // Expired or rejected: there is nothing left to continue.
      if (error instanceof ApiClientError && (error.status === 400 || error.status === 404)) {
        return start();
      }
      throw error;
    }
  };

  const session = ticket.assetId
    ? await withRetries(signal, () => resume(ticket.assetId!))
    : await start();
  ticket.assetId = session.assetId;

  const sizeOf = (index: number) =>
    Math.min(index * session.partSize, file.size) - (index - 1) * session.partSize;
  let sent = file.size - session.parts.reduce((total, part) => total + sizeOf(part.index), 0);
  input.onProgress(sent);

  for (const part of session.parts) {
    const from = (part.index - 1) * session.partSize;
    const blob = file.slice(from, from + sizeOf(part.index));
    await withRetries(signal, async () => {
      try {
        await putPart(part.url, blob, (loaded) => input.onProgress(sent + loaded), signal);
      } catch (error) {
        // What was sent of this part does not count: it has to be sent again.
        input.onProgress(sent);
        throw error;
      }
    });
    sent += blob.size;
  }

  await withRetries(signal, () =>
    request<{ asset: MediaAssetDTO }>(`${base}/${session.assetId}/complete`, {
      method: 'POST',
      signal,
      timeoutMs: COMPLETE_TIMEOUT_MS,
    }),
  );
  ticket.done = true;
  return session.assetId;
}
