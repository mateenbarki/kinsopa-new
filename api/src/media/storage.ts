/**
 * Where media bytes live.
 *
 * One interface, two implementations:
 *
 * - **r2** — Cloudflare R2, the publishing media store. Originals and the
 *   platform renders that providers download are objects in one private bucket.
 * - **local** — the development fallback used when `R2_*` is not configured: the
 *   same keys, resolved under `MEDIA_DIR`. It keeps a fresh checkout and the test
 *   suite working without credentials; it is not a durable store and the API says
 *   so at startup.
 *
 * The fallback covers the user's own uploads only. Temporary publishing media is
 * R2-only: `publishingMediaStore()` refuses to hand out the local store, so a
 * server without credentials reports that publishing cannot run instead of
 * quietly writing provider media to this host's disk.
 *
 * Everything above this file talks in *keys*, never in paths or bucket URLs, so
 * the publishing engine and the adapters never learn which backend is in use.
 *
 * Key layout:
 *
 *   media/workspaces/<workspaceId>/assets/<assetId>/original
 *   tmp/workspaces/<workspaceId>/jobs/<jobId>/<assetId>/<profile><ext>
 *
 * `media/` holds the user's own uploads and follows the asset retention sweep.
 * `tmp/` holds publishing copies and is covered by the 24-hour R2 lifecycle rule,
 * which is why the two never share a prefix.
 */

import { createReadStream, createWriteStream } from 'node:fs';
import { copyFile, mkdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { env, r2Config } from '../env.js';
import { ApiError, badRequest } from '../lib/errors.js';
import { createR2Store } from './r2.js';

export type MediaStorageBackend = 'r2' | 'local';

export interface StoredObjectInput {
  key: string;
  filePath: string;
  mime: string;
  sizeBytes: number;
}

export interface MediaStore {
  backend: MediaStorageBackend;
  /** Streams a local file into the store. Overwrites the same key. */
  putFile(input: StoredObjectInput): Promise<void>;
  /** A readable stream of the object, or null when it does not exist. */
  getStream(key: string): Promise<Readable | null>;
  /** Streams the object to a local file. False when it does not exist. */
  downloadToFile(key: string, destination: string): Promise<boolean>;
  /** A short-lived private link a provider can fetch. */
  presignGet(key: string, ttlSeconds: number): Promise<string>;
  /** Idempotent: deleting a key that is already gone is not an error. */
  deleteObject(key: string): Promise<void>;
}

/**
 * Operation counters since start, the only usage figure the API can observe
 * itself: Class A is a write (upload/delete), Class B is a read. Cloudflare's
 * dashboard stays the authority for storage size and billing.
 */
export const mediaStorageMetrics = {
  classA: 0,
  classB: 0,
  bytesUploaded: 0,
  objectsDeleted: 0,
};

export function mediaStorageSnapshot(): {
  backend: MediaStorageBackend;
  classA: number;
  classB: number;
  bytesUploaded: number;
  objectsDeleted: number;
} {
  return { backend: mediaStorageBackend(), ...mediaStorageMetrics };
}

function localRoot(): string {
  return path.resolve(env.MEDIA_DIR);
}

/** Joins a key onto MEDIA_DIR, refusing anything that would escape it. */
function localObjectPath(key: string): string {
  const root = localRoot();
  const full = path.resolve(root, key);
  if (full !== root && !full.startsWith(root + path.sep)) {
    throw badRequest('That media file is not stored correctly.');
  }
  return full;
}

async function exists(filePath: string): Promise<boolean> {
  try {
    const info = await stat(filePath);
    return info.isFile();
  } catch {
    return false;
  }
}

/**
 * The local fallback, for the user's own uploads only. Same keys, same
 * semantics, one difference: `presignGet` has no bucket to sign against, so it
 * throws — which is why publishing never goes through this store.
 */
function createLocalStore(): MediaStore {
  return {
    backend: 'local',

    async putFile(input: StoredObjectInput): Promise<void> {
      const target = localObjectPath(input.key);
      await mkdir(path.dirname(target), { recursive: true });
      // A copy, not a move: the staging file is removed by the caller once the
      // row is committed, so a crash leaves the upload retryable.
      await copyFile(input.filePath, target);
    },

    async getStream(key: string): Promise<Readable | null> {
      const filePath = localObjectPath(key);
      if (!(await exists(filePath))) return null;
      return createReadStream(filePath);
    },

    async downloadToFile(key: string, destination: string): Promise<boolean> {
      const filePath = localObjectPath(key);
      if (!(await exists(filePath))) return false;
      await mkdir(path.dirname(destination), { recursive: true });
      await pipeline(createReadStream(filePath), createWriteStream(destination));
      return true;
    },

    async presignGet(): Promise<string> {
      throw badRequest('This server has no remote media store configured.');
    },

    async deleteObject(key: string): Promise<void> {
      await rm(localObjectPath(key), { force: true });
    },
  };
}

let cached: MediaStore | null = null;

/** The store in use. Built once from the environment; `null` config means local. */
export function mediaStore(): MediaStore {
  if (!cached) {
    cached = r2Config ? createR2Store(r2Config) : createLocalStore();
  }
  return cached;
}

/** Replaces the store. Only for tests: it never leaves the process. */
export function setMediaStore(store: MediaStore | null): void {
  cached = store;
}

/**
 * The store temporary publishing objects live in. R2 only: these bytes are what
 * providers download, so they belong in the bucket, never under `MEDIA_DIR`.
 * Without credentials the caller gets a clear 503 rather than a local copy.
 */
export function publishingMediaStore(): MediaStore {
  const store = mediaStore();
  if (store.backend !== 'r2') {
    throw new ApiError(
      503,
      'media_storage_unavailable',
      'Publishing media storage is not configured on this server. Set the Cloudflare R2 credentials to publish.',
    );
  }
  return store;
}

export function mediaStorageBackend(): MediaStorageBackend {
  return mediaStore().backend;
}

/** The original exactly as the user uploaded it. `media/` is not lifecycle-managed. */
export function originalObjectKey(workspaceId: string, assetId: string): string {
  return `media/workspaces/${workspaceId}/assets/${assetId}/original`;
}

/**
 * One platform render, under the publishing job that produced it. The same
 * (asset, profile) pair is reused by every later destination, so the key of the
 * first job is the key everyone shares — upload once, fetch many.
 */
export function renderObjectKey(input: {
  workspaceId: string;
  jobId: string;
  assetId: string;
  profile: string;
  extension: string;
}): string {
  const ext = input.extension.startsWith('.') ? input.extension : `.${input.extension}`;
  return `tmp/workspaces/${input.workspaceId}/jobs/${input.jobId}/${input.assetId}/${input.profile}${ext}`;
}

/** True when a key belongs to the temporary publishing prefix. */
export function isTempObjectKey(key: string): boolean {
  return key.startsWith('tmp/');
}

/** Counts one write against the store. Called by the lifecycle and media service. */
export function countClassA(bytes = 0): void {
  mediaStorageMetrics.classA += 1;
  if (bytes > 0) mediaStorageMetrics.bytesUploaded += bytes;
}

/** Counts one read against the store. */
export function countClassB(): void {
  mediaStorageMetrics.classB += 1;
}
