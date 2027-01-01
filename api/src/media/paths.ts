/**
 * Where an upload is *staged*, and how a render is identified.
 *
 * The stored media itself lives in the media store (Cloudflare R2, see
 * `storage.ts`). Local disk is only a landing zone: the resumable parts of an
 * upload, the joined original until it is streamed into the store, and the
 * scratch file ffmpeg writes while it renders. Everything here is temporary and
 * removed as soon as the object is stored.
 *
 *   <MEDIA_DIR>/assets/<workspaceId>/<assetId>/original      the joined upload
 *   <MEDIA_DIR>/assets/<workspaceId>/<assetId>/part-<N>      resumable upload parts
 */

import path from 'node:path';
import { env } from '../env.js';

/** Absolute staging root. Read lazily so tests can set MEDIA_DIR before importing. */
export function mediaRoot(): string {
  return path.resolve(env.MEDIA_DIR);
}

export function assetDir(workspaceId: string, assetId: string): string {
  return path.join(mediaRoot(), 'assets', workspaceId, assetId);
}

/** The original exactly as uploaded (after the parts are joined), before it is stored. */
export function originalPath(workspaceId: string, assetId: string): string {
  return path.join(assetDir(workspaceId, assetId), 'original');
}

/** One part of a resumable upload, written as it arrives. */
export function partPath(workspaceId: string, assetId: string, part: number): string {
  return path.join(assetDir(workspaceId, assetId), `part-${part}`);
}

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

export interface RenderSpec {
  mime: string;
  maxEdge: number;
  targetRatio: number | null;
  mode: 'crop' | 'pad' | null;
}

/**
 * The identity of a render: everything that changes the output bytes.
 *
 * It deliberately does not include the platform. `renderProfileFor` produces the
 * same JPEG (or the same H.264/AAC MP4) for every platform that asks for the same
 * shape, so keying by the spec lets seven destinations share one uploaded object
 * instead of seven identical copies.
 */
export function renderProfileKey(spec: RenderSpec): string {
  const ratio = spec.targetRatio === null ? 'auto' : spec.targetRatio.toFixed(6);
  const mime = spec.mime.replace(/[^a-z0-9]+/g, '-');
  return `v1-${mime}-${Math.floor(spec.maxEdge)}-r${ratio}-${spec.mode ?? 'auto'}`;
}
