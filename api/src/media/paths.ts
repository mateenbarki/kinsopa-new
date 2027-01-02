/**
 * The scratch space a probe or an encoder uses.
 *
 * The stored media itself lives in the media store (Cloudflare R2, see
 * `storage.ts`). An upload is never staged on this host: its parts go into an R2
 * multipart upload as they arrive. Local disk is only ever scratch — the copy
 * ffprobe reads after an upload completes, and the file ffmpeg writes while it
 * renders — and it lives under `MEDIA_TMP_DIR` (the OS temp directory), not a
 * data volume.
 */

import { mkdir, mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { env } from '../env.js';

/**
 * A profile string like `instagram:image:feed` is a database key, not a file
 * name: everything outside `[a-z0-9]` collapses to a single dash.
 */
export function safeProfile(profile: string): string {
  const token = profile
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 100);
  return token.length > 0 ? token : 'default';
}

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

/** Extension the render is written with; drives nothing but the object name. */
export function extensionForMime(mime: string): string {
  return MIME_EXTENSIONS[mime] ?? '.bin';
}
