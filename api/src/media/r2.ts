/**
 * Cloudflare R2, through its S3-compatible API.
 *
 * The bucket is private: nothing here produces a permanent public URL, and the
 * only way a platform reads a file is a presigned GET that expires. Credentials
 * come from the environment and are never logged, put on a row or included in an
 * error message — a failure reports the operation, not the request.
 *
 * Every call is streamed: a 250 MB video goes from disk to R2 (and back) without
 * ever being held in memory.
 */

import { createReadStream, createWriteStream } from 'node:fs';
import { rm } from 'node:fs/promises';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
  type S3ClientConfig,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { R2Config } from '../env.js';
import type { MediaStore, StoredObjectInput } from './storage.js';

/** R2 reports a missing object as `NoSuchKey`, or as a 404 with no body. */
function isMissing(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const fields = error as { name?: string; Code?: string; $metadata?: { httpStatusCode?: number } };
  return (
    fields.name === 'NoSuchKey' ||
    fields.name === 'NotFound' ||
    fields.Code === 'NoSuchKey' ||
    fields.$metadata?.httpStatusCode === 404
  );
}

export function createR2Client(config: R2Config): S3Client {
  const options: S3ClientConfig = {
    region: 'auto',
    endpoint: config.endpoint,
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
    // R2 does not need the SDK's automatic flexible checksums, and sending them
    // makes some presigned PUTs fail. Ask for them only where a request needs one.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  };
  return new S3Client(options);
}

/**
 * The R2 implementation of the media store. `client` is injectable so a test can
 * assert the exact commands without network access.
 */
export function createR2Store(config: R2Config, client?: S3Client): MediaStore {
  const s3 = client ?? createR2Client(config);
  const bucket = config.bucket;

  return {
    backend: 'r2',

    async putFile(input: StoredObjectInput): Promise<void> {
      await s3.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: input.key,
          Body: createReadStream(input.filePath),
          ContentLength: input.sizeBytes,
          ContentType: input.mime,
          // Temporary private media: never cached by a proxy or a browser.
          CacheControl: 'private, no-store',
        }),
      );
    },

    async getStream(key: string): Promise<Readable | null> {
      try {
        const result = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
        const body = result.Body as Readable | undefined;
        return body ?? null;
      } catch (error) {
        if (isMissing(error)) return null;
        throw error;
      }
    },

    async downloadToFile(key: string, destination: string): Promise<boolean> {
      const stream = await this.getStream(key);
      if (!stream) return false;
      try {
        await pipeline(stream, createWriteStream(destination));
        return true;
      } catch (error) {
        await rm(destination, { force: true });
        throw error;
      }
    },

    async presignGet(key: string, ttlSeconds: number): Promise<string> {
      return getSignedUrl(s3, new GetObjectCommand({ Bucket: bucket, Key: key }), {
        expiresIn: ttlSeconds,
      });
    },

    async deleteObject(key: string): Promise<void> {
      // S3 and R2 answer 204 for a key that is already gone: deleting twice is
      // the same as deleting once, which is what a retried cleanup relies on.
      try {
        await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
      } catch (error) {
        if (isMissing(error)) return;
        throw error;
      }
    },
  };
}
