/**
 * The scratch space a probe or a byte upload uses.
 *
 * The stored media itself lives in the media store (Cloudflare R2, see
 * `storage.ts`). An upload is never staged on this host: its parts go into an R2
 * multipart upload as they arrive. Local disk is only ever scratch — the copy
 * that is checked after an upload completes, and the copy an adapter sends to a platform
 * that takes the bytes — and it lives under `MEDIA_TMP_DIR` (the OS temp directory),
 * not a data volume.
 */

import { mkdir, mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { env } from '../env.js';

/** Absolute scratch root. Read lazily so tests can set MEDIA_TMP_DIR first. */
export function scratchRoot(): string {
  return env.MEDIA_TMP_DIR;
}

/**
 * A new, uniquely named directory under the scratch root. The caller removes it
 * in a `finally`.
 *
 * The root is created on every call rather than once at boot or in the image: a
 * container's temp filesystem may be mounted empty over it, or cleared while the
 * process runs. Both steps are safe to run concurrently.
 */
export async function createScratchDir(prefix: string): Promise<string> {
  const root = scratchRoot();
  await mkdir(root, { recursive: true });
  return mkdtemp(path.join(root, prefix));
}

const MIME_EXTENSIONS: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/heic': '.heic',
  'image/avif': '.avif',
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'video/quicktime': '.mov',
};

/** Extension of a scratch copy; some platforms read it from the file name. */
export function extensionForMime(mime: string): string {
  return MIME_EXTENSIONS[mime] ?? '.bin';
}
