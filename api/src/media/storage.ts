/**
 * Where media bytes live: Cloudflare R2, through its S3-compatible API.
 *
 * There is one implementation and no local one. Every byte the API keeps — the
 * user's original upload and the per-shape renders providers download — is an
 * object in one private bucket. Nothing is written under a media directory on
 * the host: an upload's parts go straight into an R2 multipart upload, so a
 * container without a writable data volume works exactly like one with it.
 *
 * Without credentials `mediaStore()` does not fall back to disk. It throws a 503
 * that names the missing variables, because a server that quietly stores media
 * on its own filesystem hands providers links they cannot fetch and loses the
 * files on the next deploy.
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

import type { Readable } from 'node:stream';
import { env, r2Config, type R2Config } from '../env.js';
import { ApiError } from '../lib/errors.js';
import { diagnosticEvent, reportR2Client } from './diagnostics.js';
import { createR2Store } from './r2.js';

export type MediaStorageBackend = 'r2' | 'unconfigured';

export interface StoredObjectInput {
  key: string;
  filePath: string;
  mime: string;
  sizeBytes: number;
}

/** One uploaded part: the number and the ETag completion needs. */
export interface MultipartPart {
  partNumber: number;
  etag: string;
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
  /**
   * Starts a multipart upload and returns its id. This is how an upload arrives:
   * the browser's parts are relayed into it, so no staging file is ever written.
   */
  createMultipartUpload(input: { key: string; mime: string }): Promise<string>;
  /** Stores one part and returns its ETag. A repeated part number overwrites. */
  uploadPart(input: {
    key: string;
    uploadId: string;
    partNumber: number;
    body: Buffer;
  }): Promise<string>;
  /** Assembles the parts into the object at `key`. */
  completeMultipartUpload(input: {
    key: string;
    uploadId: string;
    parts: MultipartPart[];
  }): Promise<void>;
  /** Abandons an upload and the parts stored so far. Idempotent. */
  abortMultipartUpload(input: { key: string; uploadId: string }): Promise<void>;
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

/** The message every unconfigured-store failure carries: what to set, not a value. */
export const MEDIA_STORE_NOT_CONFIGURED =
  'Media storage is not configured on this server. Set R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, ' +
  'R2_SECRET_ACCESS_KEY and R2_BUCKET_NAME to store media in Cloudflare R2.';

let cached: MediaStore | null = null;

/**
 * The store for a configuration, or the 503 that says why there is none. Exported
 * so the refusal can be checked without depending on the environment under test.
 */
export function createMediaStore(config: R2Config | null): MediaStore {
  if (!config) {
    diagnosticEvent(
      'r2.client_unavailable',
      {
        accountIdPresent: Boolean(env.R2_ACCOUNT_ID),
        accessKeyIdPresent: Boolean(env.R2_ACCESS_KEY_ID),
        secretAccessKeyPresent: Boolean(env.R2_SECRET_ACCESS_KEY),
      },
      'error',
    );
    throw new ApiError(503, 'media_storage_unavailable', MEDIA_STORE_NOT_CONFIGURED);
  }
  const store = createR2Store(config);
  reportR2Client(config);
  return store;
}

/**
 * The store in use. Built once from the environment. With no credentials there is
 * nothing to return: the caller gets a 503 instead of a local disk to write to.
 */
export function mediaStore(): MediaStore {
  if (!cached) cached = createMediaStore(r2Config);
  return cached;
}

/** Replaces the store. Only for tests: it never leaves the process. */
export function setMediaStore(store: MediaStore | null): void {
  cached = store;
}

/**
 * The store temporary publishing objects live in. It is the same bucket: these
 * bytes are what providers download, so they are private objects with presigned
 * links, never a local copy. Kept as a named entry point because publishing
 * refuses to run without a store, which is worth saying at the call site.
 */
export function publishingMediaStore(): MediaStore {
  return mediaStore();
}

/** What `/healthz` reports. Never throws: an unconfigured store is a state, not an error. */
export function mediaStorageBackend(): MediaStorageBackend {
  return r2Config ? 'r2' : 'unconfigured';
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
