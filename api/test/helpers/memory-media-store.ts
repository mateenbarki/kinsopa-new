import { readFile, writeFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import type { MediaStore } from '../../src/media/storage.js';

/**
 * An in-memory stand-in for Cloudflare R2.
 *
 * It speaks the same interface as the real store, so a test can assert *what* is
 * uploaded, downloaded and deleted without a network or a bucket. `failDeletes`
 * makes the next deletions throw, which is how the retry path is exercised.
 */
export interface MemoryMediaStore extends MediaStore {
  objects: Map<string, Buffer>;
  puts: { key: string; mime: string; sizeBytes: number }[];
  deletes: string[];
  presigns: { key: string; ttl: number }[];
  failDeletes: boolean;
}

export function memoryMediaStore(): MemoryMediaStore {
  const store: MemoryMediaStore = {
    backend: 'r2',
    objects: new Map(),
    puts: [],
    deletes: [],
    presigns: [],
    failDeletes: false,

    async putFile(input): Promise<void> {
      store.objects.set(input.key, await readFile(input.filePath));
      store.puts.push({ key: input.key, mime: input.mime, sizeBytes: input.sizeBytes });
    },

    async getStream(key): Promise<Readable | null> {
      const bytes = store.objects.get(key);
      return bytes ? Readable.from(bytes) : null;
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
  };

  return store;
}
