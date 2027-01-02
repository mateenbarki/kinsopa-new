/** Sending a stored file over HTTP: whole, one range of it, or only its headers. */

import type { FastifyReply, FastifyRequest } from 'fastify';
import type { StoredFile } from '../services/media.js';
import type { ByteRange } from './storage.js';

/**
 * The range a request asks for. Null means the whole file: no range, several at once, or
 * something that is not a byte range, all of which a server may ignore.
 */
export function parseRange(header: string | undefined, size: number): ByteRange | 'invalid' | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header?.trim() ?? '');
  if (!match || (!match[1] && !match[2])) return null;
  const [first, last] = [match[1]!, match[2]!];
  // `bytes=-500` is the last 500 bytes.
  const start = first ? Number(first) : Math.max(0, size - Number(last));
  const end = first && last ? Math.min(Number(last), size - 1) : size - 1;
  return start > end || (!first && Number(last) === 0) ? 'invalid' : { start, end };
}

export async function sendStoredFile(
  request: FastifyRequest,
  reply: FastifyReply,
  file: StoredFile,
): Promise<FastifyReply> {
  const range = parseRange(request.headers.range, file.sizeBytes);
  reply.header('accept-ranges', 'bytes');
  if (range === 'invalid') {
    return reply.code(416).header('content-range', `bytes */${file.sizeBytes}`).send();
  }

  // Opened first: a file that is gone is a 404, not an empty 200.
  const stream = request.method === 'HEAD' ? null : await file.open(range ?? undefined);
  reply.header('content-type', file.mime);
  reply.header('cache-control', 'private, max-age=300');
  reply.header('content-length', range ? range.end - range.start + 1 : file.sizeBytes);
  if (range) {
    reply
      .code(206)
      .header('content-range', `bytes ${range.start}-${range.end}/${file.sizeBytes}`);
  }
  return stream ? reply.send(stream) : reply.send();
}
