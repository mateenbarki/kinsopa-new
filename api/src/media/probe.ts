/**
 * What an uploaded file really is, read from its own bytes.
 *
 * The extension, the browser's `content-type` and anything else a client says are claims:
 * a PDF renamed to `.jpg` must fail here. This is the server's own check. It runs the
 * header readers of `@kinsopa/shared` on the stored file and starts no other program.
 *
 * It reads headers only. The signature, the container's structure, the codecs and the size
 * are checked; whether every frame can be decoded is not.
 */

import { open } from 'node:fs/promises';
import {
  IMAGE_HEADER_BYTES,
  readImageHeader,
  readVideoHeader,
  type ByteReader,
  type ImageHeader,
} from '@kinsopa/shared';
import { badRequest } from '../lib/errors.js';

/** Metadata in front of a JPEG's size rarely passes 1 MB. This is where the search ends. */
const LONG_IMAGE_HEADER_BYTES = 16 * 1024 * 1024;
/**
 * A real video needs a few hundred reads. A file built to have its index walked forever
 * runs into this instead of keeping the server busy.
 */
const MAX_READS = 10_000;

export interface ProbeResult {
  kind: 'image' | 'video';
  mimeType: string;
  /** As displayed: EXIF orientation and video rotation are applied. */
  width: number;
  height: number;
  durationSec: number | null;
  videoCodec: string | null;
  audioCodec: string | null;
  /** What the compatibility planner needs besides the columns of the asset row. */
  details: ProbeDetails;
}

/** Null is "the header does not say", which the planner never takes for a fault. */
export interface ProbeDetails {
  fps: number | null;
  audioChannels: number | null;
  audioSampleRate: number | null;
  indexFirst: boolean | null;
  fragmented: boolean;
}

const NO_DETAILS: ProbeDetails = {
  fps: null,
  audioChannels: null,
  audioSampleRate: null,
  indexFirst: null,
  fragmented: false,
};

async function readImage(read: ByteReader, size: number): Promise<ImageHeader | null> {
  const header = readImageHeader(await read(0, IMAGE_HEADER_BYTES));
  if (header?.mimeType !== 'image/jpeg' || header.width || size <= IMAGE_HEADER_BYTES) return header;
  return readImageHeader(await read(0, LONG_IMAGE_HEADER_BYTES));
}

/**
 * Reads what the file really is. Anything that is not a picture or a video a platform can
 * be given (a PDF, an audio file, a container nobody publishes) is rejected with a message
 * for the user.
 */
export async function probeMedia(filePath: string): Promise<ProbeResult> {
  const handle = await open(filePath, 'r');
  try {
    const { size } = await handle.stat();
    let reads = 0;
    const read: ByteReader = async (offset, length) => {
      reads += 1;
      if (reads > MAX_READS) throw badRequest('That file is damaged and cannot be read.');
      const available = Math.min(length, size - offset);
      if (!(available > 0)) return new Uint8Array(0);
      const buffer = Buffer.alloc(available);
      const { bytesRead } = await handle.read(buffer, 0, available, offset);
      return buffer.subarray(0, bytesRead);
    };

    const image = await readImage(read, size);
    if (image) {
      if (image.mimeType === 'image/heic' || image.mimeType === 'image/avif') {
        throw badRequest('HEIC and AVIF photos have to be converted to JPEG before they are uploaded.');
      }
      if (!image.width || !image.height) {
        throw badRequest('That picture is damaged and cannot be read.');
      }
      return {
        kind: 'image',
        mimeType: image.mimeType,
        width: image.width,
        height: image.height,
        durationSec: null,
        videoCodec: null,
        audioCodec: null,
        details: NO_DETAILS,
      };
    }

    const video = await readVideoHeader(read, size);
    if (!video?.width || !video.height) {
      throw badRequest(
        'That file is not an image or a video we can read. Use JPEG, PNG, WebP or GIF, or MP4, MOV, WebM or MKV.',
      );
    }
    return {
      kind: 'video',
      mimeType: video.mimeType,
      width: video.width,
      height: video.height,
      durationSec: video.durationSec,
      videoCodec: video.videoCodec,
      audioCodec: video.audioCodec,
      details: {
        fps: video.fps,
        audioChannels: video.audioChannels,
        audioSampleRate: video.audioSampleRate,
        indexFirst: video.moovFirst,
        fragmented: video.fragmented,
      },
    };
  } finally {
    await handle.close();
  }
}

/** The kind a declared MIME type claims to be, or null when it claims nothing. */
export function kindForMime(mimeType: string): 'image' | 'video' | null {
  const mime = mimeType.trim().toLowerCase();
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  return null;
}

/**
 * The probe wins: the row stores what the file really is. When the client said
 * "image" and the bytes are a video, that is an error the user can act on.
 */
export function assertProbeMatchesDeclaration(
  probe: ProbeResult,
  declaredMime: string,
): ProbeResult {
  const declaredKind = kindForMime(declaredMime);
  if (declaredKind && declaredKind !== probe.kind) {
    throw badRequest(`That file is not ${declaredKind === 'image' ? 'an image' : 'a video'}.`);
  }
  return probe;
}
