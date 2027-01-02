/**
 * Reading a file the user picked, without sending it anywhere.
 *
 * Only headers are read: enough to know what the file is and what each platform
 * would say about it. The file stays on the device until the user posts.
 */
import {
  IMAGE_HEADER_BYTES,
  readImageHeader,
  readVideoHeader,
  type ByteReader,
  type MediaFacts,
} from '@kinsopa/shared';
import { isHeic } from './worker/drawImage';
import { UnsupportedConversionError } from './worker/messages';
import { runInWorker } from './worker/run';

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
    mkv: 'video/x-matroska',
    ts: 'video/mp2t',
    mts: 'video/mp2t',
    m2ts: 'video/mp2t',
  };
  return known[extension] ?? 'application/octet-stream';
}

export function kindForFile(file: File): 'image' | 'video' | null {
  // Some systems name an unrelated type for .ts and .mts, or none for HEIC.
  const mime = /^(image|video)\//.test(file.type) ? file.type : guessMime(file.name);
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  return null;
}

/** Reads ranges of a file as they are asked for, never the whole of it. */
export function blobReader(blob: Blob): ByteReader {
  return async (offset, length) =>
    new Uint8Array(await blob.slice(offset, offset + length).arrayBuffer());
}

/** A file the user has to replace; the message says why. */
export class UnreadableFileError extends Error {
  override name = 'UnreadableFileError';
}

/** A picture to show for a file the browser itself cannot show. */
type OnPreview = (preview: Blob) => void;

/** The size the browser itself shows a picture at. Null when it cannot open it. */
async function nativeSize(file: File): Promise<{ width: number; height: number } | null> {
  const url = URL.createObjectURL(file);
  try {
    return await new Promise((resolve) => {
      const image = new Image();
      image.onload = () =>
        resolve(
          image.naturalWidth > 0 && image.naturalHeight > 0
            ? { width: image.naturalWidth, height: image.naturalHeight }
            : null,
        );
      image.onerror = () => resolve(null);
      image.src = url;
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** A HEIC photo in a browser that cannot show it, opened with libheif. */
async function openHeic(file: File, onPreview?: OnPreview): Promise<{ width: number; height: number }> {
  try {
    const opened = await runInWorker({ task: 'picture', file });
    if (opened.type !== 'picture') throw new Error('No picture.');
    onPreview?.(opened.preview);
    return opened;
  } catch (error) {
    throw new UnreadableFileError(
      error instanceof UnsupportedConversionError
        ? `This browser cannot open this HEIC photo. ${error.message} Export it as JPEG, or use Safari.`
        : `${error instanceof Error ? error.message : 'This HEIC photo cannot be read.'} You can also export it as JPEG.`,
    );
  }
}

/** The bytes say which format it is; the browser's own decoder says how large, and upright. */
async function inspectImage(file: File, onPreview?: OnPreview): Promise<MediaFacts> {
  const header = readImageHeader(
    new Uint8Array(await file.slice(0, IMAGE_HEADER_BYTES).arrayBuffer()),
  );
  if (!header) {
    throw new UnreadableFileError('This is not an image we can read. Use JPEG, PNG, WebP or HEIC.');
  }
  const size =
    (await nativeSize(file)) ?? (isHeic(header.mimeType) ? await openHeic(file, onPreview) : null);
  if (!size) throw new UnreadableFileError('This is not an image this browser can open.');
  return {
    kind: 'image',
    mimeType: header.mimeType,
    sizeBytes: file.size,
    width: size.width,
    height: size.height,
    durationSec: null,
  };
}

/**
 * The length of a recording that does not state it, asked of the browser's own
 * player. Null when the player cannot tell either.
 */
function playerDuration(file: File): Promise<number | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    const finish = (value: number | null) => {
      clearTimeout(timer);
      video.removeAttribute('src');
      URL.revokeObjectURL(url);
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), 5000);
    const read = () => {
      if (Number.isFinite(video.duration) && video.duration > 0) finish(video.duration);
      // A live recording reports Infinity until something seeks past its end.
      else video.currentTime = 1e9;
    };
    video.preload = 'metadata';
    video.onloadedmetadata = read;
    video.ondurationchange = () => {
      if (Number.isFinite(video.duration)) read();
    };
    video.onerror = () => finish(null);
    video.src = url;
  });
}

/**
 * Mediabunny reads it in the worker. The header reader alone is the way out for a browser
 * that cannot start that worker, and for the odd file Mediabunny does not take.
 */
async function inspectVideo(file: File): Promise<MediaFacts> {
  try {
    const found = await runInWorker({ task: 'video', file });
    if (found.type === 'video') return found.facts;
  } catch {
    // The header reader has the last word on whether this is a video at all.
  }
  const header = await readVideoHeader(blobReader(file), file.size);
  if (!header?.width || !header.height) {
    throw new UnreadableFileError(
      'This is not a video we can read. Use MP4, MOV, WebM, MKV or MPEG-TS.',
    );
  }
  const { moovFirst, durationSec, ...details } = header;
  return {
    kind: 'video',
    sizeBytes: file.size,
    ...details,
    durationSec: durationSec ?? (await playerDuration(file)),
    indexFirst: moovFirst,
  };
}

/** What the file really is. Throws `UnreadableFileError` when it cannot be used. */
export function inspectFile(
  file: File,
  kind: 'image' | 'video',
  onPreview?: OnPreview,
): Promise<MediaFacts> {
  if (file.size === 0) return Promise.reject(new UnreadableFileError('This file is empty.'));
  return kind === 'image' ? inspectImage(file, onPreview) : inspectVideo(file);
}
