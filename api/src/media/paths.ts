/**
 * Where media lives on disk.
 *
 * One upload is stored once as an original and rendered per profile:
 *
 *   <MEDIA_DIR>/assets/<workspaceId>/<assetId>/original      the file as uploaded
 *   <MEDIA_DIR>/assets/<workspaceId>/<assetId>/part-<N>      resumable upload parts
 *   <MEDIA_DIR>/renders/<assetId>/<safeProfile><ext>         one copy per render profile
 *
 * The database stores *relative* storage keys (see `originalStorageKey` /
 * `renderStorageKey`) so the rows survive moving MEDIA_DIR, and every path is
 * resolved through `resolveStorageKey`, which refuses to escape the media root.
 */

import path from 'node:path';
import { env } from '../env.js';
import { badRequest } from '../lib/errors.js';

/** Absolute media root. Read lazily so tests can set MEDIA_DIR before importing. */
export function mediaRoot(): string {
  return path.resolve(env.MEDIA_DIR);
}

export function assetDir(workspaceId: string, assetId: string): string {
  return path.join(mediaRoot(), 'assets', workspaceId, assetId);
}

/** The original exactly as uploaded (after the parts are joined). */
export function originalPath(workspaceId: string, assetId: string): string {
  return path.join(assetDir(workspaceId, assetId), 'original');
}

/** One part of a resumable upload, written as it arrives. */
export function partPath(workspaceId: string, assetId: string, part: number): string {
  return path.join(assetDir(workspaceId, assetId), `part-${part}`);
}

export function renderDir(assetId: string): string {
  return path.join(mediaRoot(), 'renders', assetId);
}

/**
 * A profile string like `instagram:image:image:crop` is a database key, not a
 * file name: everything outside `[a-z0-9]` collapses to a single dash.
 */
export function safeProfile(profile: string): string {
  const token = profile
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 100);
  return token.length > 0 ? token : 'default';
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

/** Extension the render is written with; drives nothing but the file name. */
export function extensionForMime(mime: string): string {
  return MIME_EXTENSIONS[mime] ?? '.bin';
}

export function renderPath(assetId: string, profile: string, extension: string): string {
  const ext = extension.startsWith('.') ? extension : `.${extension}`;
  return path.join(renderDir(assetId), `${safeProfile(profile)}${ext}`);
}

export function originalStorageKey(workspaceId: string, assetId: string): string {
  return `assets/${workspaceId}/${assetId}/original`;
}

export function renderStorageKey(assetId: string, profile: string, extension: string): string {
  const ext = extension.startsWith('.') ? extension : `.${extension}`;
  return `renders/${assetId}/${safeProfile(profile)}${ext}`;
}

/** Joins a stored key onto the media root, refusing anything that escapes it. */
export function resolveStorageKey(storageKey: string): string {
  const root = mediaRoot();
  const full = path.resolve(root, storageKey);
  if (full !== root && !full.startsWith(root + path.sep)) {
    throw badRequest('That media file is not stored correctly.');
  }
  return full;
}
