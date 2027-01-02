/**
 * Cloudflare R2, through its S3-compatible API.
 *
 * The bucket is private: nothing here produces a permanent public URL, and the
 * only way a platform reads a file is a presigned GET that expires. Credentials
 * come from the environment and are never logged, put on a row or included in an
 * error message — a failure reports the operation, not the request.
 *
 * Downloads are streamed, so a 250 MB video is never held in memory. Uploads arrive in parts, and each part
 * is relayed into a multipart upload as the bounded Buffer the route received.
 */

import { createReadStream, createWriteStream } from 'node:fs';
import { rm } from 'node:fs/promises';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
  type S3ClientConfig,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { R2Config } from '../env.js';
import { countHttpRequest, R2_REGION, r2Operation } from './diagnostics.js';
import { hideFromLogs } from './r2-errors.js';
import type { ByteRange, MediaStore, StoredObjectInput } from './storage.js';

/**
 * R2 reports a missing object as `NoSuchKey`, or as a 404 with no body. A missing
 * *bucket* is a 404 too, and that is a wrong setting, not an object that is gone.
 */
function isMissing(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const fields = error as { name?: string; Code?: string; $metadata?: { httpStatusCode?: number } };
  if (fields.name === 'NoSuchBucket' || fields.Code === 'NoSuchBucket') return false;
  return (
    fields.name === 'NoSuchKey' ||
    fields.name === 'NotFound' ||
    fields.Code === 'NoSuchKey' ||
    fields.$metadata?.httpStatusCode === 404
  );
}

export function createR2Client(config: R2Config): S3Client {
  const options: S3ClientConfig = {
    region: R2_REGION,
    endpoint: config.endpoint,
    // The bucket goes in the path (`<endpoint>/<bucket>/<key>`). Without this the
    // SDK prefixes the host with the bucket name, which R2's account endpoint and
    // any custom R2_ENDPOINT (a private S3 server) do not serve.
    forcePathStyle: true,
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
    // R2 does not need the SDK's automatic flexible checksums, and sending them
    // makes some presigned PUTs fail. Ask for them only where a request needs one.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  };
  hideFromLogs(config.accessKeyId, config.secretAccessKey);
  const client = new S3Client(options);
  // The last step before the network, inside the SDK's retry loop: it sees every
  // request that is really sent, which is what Cloudflare counts.
  client.middlewareStack.add((next) => (args) => countHttpRequest(() => next(args)), {
    step: 'deserialize',
    priority: 'high',
    name: 'countHttpRequest',
  });
  return client;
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
      await r2Operation(
        'PutObject',
        { bucket, objectKey: input.key, transferBytes: input.sizeBytes },
        () =>
          s3.send(
            new PutObjectCommand({
              Bucket: bucket,
              Key: input.key,
              Body: createReadStream(input.filePath),
              ContentLength: input.sizeBytes,
              ContentType: input.mime,
              // Temporary private media: never cached by a proxy or a browser.
              CacheControl: 'private, no-store',
            }),
          ),
      );
    },

    async getStream(key: string, range?: ByteRange): Promise<Readable | null> {
      try {
        const result = await r2Operation('GetObject', { bucket, objectKey: key }, () =>
          s3.send(
            new GetObjectCommand({
              Bucket: bucket,
              Key: key,
              ...(range ? { Range: `bytes=${range.start}-${range.end}` } : {}),
            }),
          ),
        );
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
        await r2Operation('DeleteObject', { bucket, objectKey: key }, () =>
          s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: key })),
        );
      } catch (error) {
        if (isMissing(error)) return;
        throw error;
      }
    },

    async createMultipartUpload(input: { key: string; mime: string }): Promise<string> {
      const result = await r2Operation(
        'CreateMultipartUpload',
        { bucket, objectKey: input.key },
        () =>
          s3.send(
            new CreateMultipartUploadCommand({
              Bucket: bucket,
              Key: input.key,
              ContentType: input.mime,
              CacheControl: 'private, no-store',
            }),
          ),
      );
      if (!result.UploadId) throw new Error('R2 did not return a multipart upload id.');
      return result.UploadId;
    },

    async uploadPart(input: {
      key: string;
      uploadId: string;
      partNumber: number;
      body: Buffer;
    }): Promise<string> {
      // The part is already a bounded Buffer: the route caps it at UPLOAD_PART_MB,
      // so relaying it needs no temporary file on this host.
      const result = await r2Operation(
        'UploadPart',
        {
          bucket,
          objectKey: input.key,
          partNumber: input.partNumber,
          transferBytes: input.body.length,
        },
        () =>
          s3.send(
            new UploadPartCommand({
              Bucket: bucket,
              Key: input.key,
              UploadId: input.uploadId,
              PartNumber: input.partNumber,
              Body: input.body,
              ContentLength: input.body.length,
            }),
          ),
      );
      if (!result.ETag) throw new Error('R2 did not return a part ETag.');
      return result.ETag;
    },

    async completeMultipartUpload(input: {
      key: string;
      uploadId: string;
      parts: { partNumber: number; etag: string }[];
    }): Promise<void> {
      await r2Operation('CompleteMultipartUpload', { bucket, objectKey: input.key }, () =>
        s3.send(
          new CompleteMultipartUploadCommand({
            Bucket: bucket,
            Key: input.key,
            UploadId: input.uploadId,
            MultipartUpload: {
              Parts: input.parts.map((part) => ({
                ETag: part.etag,
                PartNumber: part.partNumber,
              })),
            },
          }),
        ),
      );
    },

    async abortMultipartUpload(input: { key: string; uploadId: string }): Promise<void> {
      // An upload that was already completed or aborted answers NoSuchUpload: the
      // caller wanted it gone, and it is.
      try {
        await r2Operation('AbortMultipartUpload', { bucket, objectKey: input.key }, () =>
          s3.send(
            new AbortMultipartUploadCommand({
              Bucket: bucket,
              Key: input.key,
              UploadId: input.uploadId,
            }),
          ),
        );
      } catch (error) {
        if (isMissing(error)) return;
        const name = (error as { name?: string } | null)?.name;
        if (name === 'NoSuchUpload') return;
        throw error;
      }
    },
  };
}
