import type { MediaAssetDTO, UploadSessionDTO } from '@kinsopa/shared';
import { API_BASE, ApiClientError, type RequestOptions } from './api';

type Request = <T>(path: string, options?: RequestOptions) => Promise<T>;

/** Fallback when the browser reports no type (common for HEIC and drag/drop). */
export function guessMime(fileName: string): string {
  const extension = fileName.split('.').pop()?.toLowerCase() ?? '';
  const known: Record<string, string> = {
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    png: 'image/png',
    webp: 'image/webp',
    gif: 'image/gif',
    heic: 'image/heic',
    heif: 'image/heif',
    mp4: 'video/mp4',
    m4v: 'video/mp4',
    mov: 'video/quicktime',
    webm: 'video/webm',
  };
  return known[extension] ?? 'application/octet-stream';
}

export function kindForFile(file: File): 'image' | 'video' | null {
  const mime = file.type || guessMime(file.name);
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  return null;
}

function absoluteUploadUrl(url: string): string {
  if (/^https?:\/\//i.test(url)) return url;
  if (url.startsWith('/api/')) return url;
  return `${API_BASE}${url.startsWith('/') ? url : `/${url}`}`;
}

/** PUTs one part to its signed URL, reporting bytes as they leave the browser. */
function putPart(
  url: string,
  blob: Blob,
  onProgress: (loaded: number) => void,
  signal?: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', absoluteUploadUrl(url));
    xhr.setRequestHeader('content-type', 'application/octet-stream');
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(event.loaded);
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress(blob.size);
        resolve();
        return;
      }
      reject(new ApiClientError(xhr.status, 'upload_failed', 'That file could not be uploaded.'));
    };
    xhr.onerror = () =>
      reject(new ApiClientError(0, 'network_error', 'The upload was interrupted. Try again.'));
    xhr.onabort = () =>
      reject(new ApiClientError(0, 'aborted', 'The upload was cancelled.'));
    signal?.addEventListener('abort', () => xhr.abort(), { once: true });
    xhr.send(blob);
  });
}

/**
 * Uploads one file straight to the media store: the API signs a session, the
 * browser PUTs each part itself, then the API probes the result and returns the
 * real metadata. No file body passes through a JSON request handler.
 */
export async function uploadFile(input: {
  request: Request;
  workspaceId: string;
  file: File;
  kind: 'image' | 'video';
  onProgress?: (percent: number) => void;
  signal?: AbortSignal;
}): Promise<MediaAssetDTO> {
  const { file } = input;
  const session = await input.request<UploadSessionDTO>(
    `/v1/workspaces/${input.workspaceId}/media`,
    {
      method: 'POST',
      body: {
        fileName: file.name || 'upload',
        mimeType: file.type || guessMime(file.name),
        sizeBytes: file.size,
        kind: input.kind,
      },
    },
  );

  const partSize = session.partSize > 0 ? session.partSize : file.size || 1;
  const totalParts = Math.max(1, Math.ceil(file.size / partSize));
  let uploadedBytes = 0;

  for (let index = 0; index < totalParts; index += 1) {
    const start = index * partSize;
    const blob = file.slice(start, Math.min(start + partSize, file.size));
    const part = session.parts[index];
    if (!part) {
      throw new ApiClientError(0, 'upload_failed', 'The upload session expired. Try again.');
    }
    await putPart(
      part.url,
      blob,
      (loaded) => {
        const percent = file.size > 0 ? ((uploadedBytes + loaded) / file.size) * 100 : 100;
        input.onProgress?.(Math.min(99, Math.round(percent)));
      },
      input.signal,
    );
    uploadedBytes += blob.size;
  }

  const { asset } = await input.request<{ asset: MediaAssetDTO }>(
    `/v1/workspaces/${input.workspaceId}/media/${session.assetId}/complete`,
    { method: 'POST' },
  );
  input.onProgress?.(100);
  return asset;
}
