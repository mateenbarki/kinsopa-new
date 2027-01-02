import { readFile, writeFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import type { MediaStore } from '../../src/media/storage.js';

/**
 * An in-memory stand-in for Cloudflare R2.
 *
 * It speaks the same interface as the real store — including the multipart
 * upload an upload arrives through — so a test can assert *what* is uploaded,
 * downloaded and deleted without a network or a bucket. `failDeletes` makes the
 * next deletions throw, which is how the retry path is exercised.
 */
export interface MemoryMediaStore extends MediaStore {
  objects: Map<string, Buffer>;
  puts: { key: string; mime: string; sizeBytes: number }[];
  deletes: string[];
  presigns: { key: string; ttl: number }[];
  /** Multipart uploads that have not been completed or aborted yet. */
  uploads: Map<string, { key: string; mime: string; parts: Map<number, Buffer> }>;
  parts: { key: string; uploadId: string; partNumber: number; sizeBytes: number }[];
  aborts: string[];
  failDeletes: boolean;
}

export function memoryMediaStore(): MemoryMediaStore {
  const store: MemoryMediaStore = {
    backend: 'r2',
    objects: new Map(),
    puts: [],
    deletes: [],
    presigns: [],
    uploads: new Map(),
    parts: [],
    aborts: [],
    failDeletes: false,

    async putFile(input): Promise<void> {
      store.objects.set(input.key, await readFile(input.filePath));
      store.puts.push({ key: input.key, mime: input.mime, sizeBytes: input.sizeBytes });
    },

    async getStream(key, range): Promise<Readable | null> {
      const bytes = store.objects.get(key);
      if (!bytes) return null;
      return Readable.from(range ? bytes.subarray(range.start, range.end + 1) : bytes);
    },

    async downloadToFile(key, destination): Promise<boolean> {
      const bytes = store.objects.get(key);
      if (!bytes) return false;
      await writeFile(destination, bytes);
      return true;
    },

    async presignGet(key, ttlSeconds): Promise<string> {
      store.presigns.push({ key, ttl: ttlSeconds });
      return `https://r2.example/${key}?X-Amz-Expires=${ttlSeconds}`;
    },

    async deleteObject(key): Promise<void> {
      if (store.failDeletes) throw new Error('R2 is unreachable');
      store.objects.delete(key);
      store.deletes.push(key);
    },

    async createMultipartUpload(input): Promise<string> {
      const uploadId = `upload-${store.uploads.size + 1}-${input.key}`;
      store.uploads.set(uploadId, { key: input.key, mime: input.mime, parts: new Map() });
      return uploadId;
    },

    async uploadPart(input): Promise<string> {
      const upload = store.uploads.get(input.uploadId);
      if (!upload) throw new Error('NoSuchUpload');
      upload.parts.set(input.partNumber, input.body);
      store.parts.push({
        key: input.key,
        uploadId: input.uploadId,
        partNumber: input.partNumber,
        sizeBytes: input.body.length,
      });
      return `"etag-${input.uploadId}-${input.partNumber}"`;
    },

    async completeMultipartUpload(input): Promise<void> {
      const upload = store.uploads.get(input.uploadId);
      if (!upload) throw new Error('NoSuchUpload');
      const chunks = input.parts.map((part) => {
        const bytes = upload.parts.get(part.partNumber);
        if (!bytes) throw new Error(`Part ${part.partNumber} was never uploaded`);
        return bytes;
      });
      store.objects.set(input.key, Buffer.concat(chunks));
      store.uploads.delete(input.uploadId);
    },

    async abortMultipartUpload(input): Promise<void> {
      store.uploads.delete(input.uploadId);
      store.aborts.push(input.uploadId);
    },
  };

  return store;
}
