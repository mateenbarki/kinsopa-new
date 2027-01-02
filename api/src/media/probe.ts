/**
 * Real media metadata, from ffprobe.
 *
 * The extension and the browser's `content-type` are claims, not facts: a PDF
 * renamed to `.jpg` must fail here. The container and the codecs decide the
 * kind and the MIME type, and the probe result always wins over the declaration.
 */

import { execFile } from 'node:child_process';
import { open } from 'node:fs/promises';
import { promisify } from 'node:util';
import {
  IMAGE_HEADER_BYTES,
  readImageHeader,
  readVideoHeader,
  type ByteReader,
  type ImageHeader,
  type VideoHeader,
} from '@kinsopa/shared';
import { badRequest, unavailable } from '../lib/errors.js';
import { diagnosticEvent } from './diagnostics.js';
import { mediaToolCommand } from './tools.js';

const execFileAsync = promisify(execFile);

const PROBE_TIMEOUT_MS = 30_000;

export interface ProbeResult {
  kind: 'image' | 'video';
  mimeType: string;
  /** As displayed: EXIF orientation and video rotation are applied. */
  width: number | null;
  height: number | null;
  durationSec: number | null;
  videoCodec: string | null;
  audioCodec: string | null;
  /** What the compatibility planner needs besides the columns of the asset row. */
  details: ProbeDetails;
}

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

interface FfprobeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  duration?: string;
  avg_frame_rate?: string;
  channels?: number;
  sample_rate?: string;
  disposition?: { attached_pic?: number };
  tags?: { rotate?: string };
  side_data_list?: { rotation?: number }[];
}

interface FfprobeOutput {
  format?: { format_name?: string; duration?: string };
  streams?: FfprobeStream[];
}

/** Codec → image MIME. Only these can be an image on their own. */
const IMAGE_CODECS: Record<string, string> = {
  png: 'image/png',
  apng: 'image/png',
  mjpeg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  heic: 'image/heic',
  heif: 'image/heic',
  avif: 'image/avif',
  bmp: 'image/bmp',
  tiff: 'image/tiff',
};

/** Demuxers that only ever carry a still image. */
const IMAGE_CONTAINERS = new Set([
  'png_pipe',
  'apng',
  'jpeg_pipe',
  'mjpeg',
  'webp_pipe',
  'webp',
  'gif',
  'gif_pipe',
  'image2',
  'heif',
  'avif',
  'bmp_pipe',
  'tiff_pipe',
]);

/** Containers that mean "this is a movie", so an mjpeg stream inside is video. */
const MOVIE_CONTAINERS = new Set([
  'mov',
  'mp4',
  'm4a',
  'm4v',
  '3gp',
  '3g2',
  'mj2',
  'matroska',
  'webm',
  'avi',
  'mpegts',
  'mpeg',
  'flv',
  'ogg',
  'asf',
  'wav',
]);

const VIDEO_CONTAINER_MIME: Record<string, string> = {
  mov: 'video/mp4',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mj2: 'video/mp4',
  '3gp': 'video/3gpp',
  '3g2': 'video/3gpp2',
  webm: 'video/webm',
  matroska: 'video/x-matroska',
  avi: 'video/x-msvideo',
  mpegts: 'video/mp2t',
  mpeg: 'video/mpeg',
  flv: 'video/x-flv',
  ogg: 'video/ogg',
  asf: 'video/x-ms-asf',
};

const IMAGE_CONTAINER_MIME: Record<string, string> = {
  png_pipe: 'image/png',
  apng: 'image/png',
  jpeg_pipe: 'image/jpeg',
  mjpeg: 'image/jpeg',
  webp_pipe: 'image/webp',
  gif: 'image/gif',
  gif_pipe: 'image/gif',
  heif: 'image/heic',
  avif: 'image/avif',
  bmp_pipe: 'image/bmp',
  tiff_pipe: 'image/tiff',
};

/**
 * The bytes, not the file name, decide which demuxer to use. ffprobe's `image2`
 * demuxer happily guesses "mjpeg" from a `.jpg` extension and reports a 0×0
 * frame, so a renamed PDF would otherwise look like an image.
 */
async function sniffImageDemuxer(filePath: string): Promise<string | null> {
  let head: Buffer;
  try {
    const handle = await open(filePath, 'r');
    try {
      const buffer = Buffer.alloc(32);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      head = buffer.subarray(0, bytesRead);
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
  if (head.length < 12) return null;

  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'mjpeg';
  if (head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return 'png_pipe';
  }
  if (head.subarray(0, 4).toString('latin1') === 'GIF8') return 'gif';
  if (head.subarray(0, 4).toString('latin1') === 'RIFF' && head.subarray(8, 12).toString('latin1') === 'WEBP') {
    return 'webp_pipe';
  }
  // AVIF/HEIC are ISO-BMFF; only AVIF has a demuxer of its own here.
  if (head.subarray(4, 8).toString('latin1') === 'ftyp') {
    const brand = head.subarray(8, 12).toString('latin1');
    if (brand === 'avif' || brand === 'avis') return 'avif';
  }
  return null;
}

/** The container header, read with the same code the browser's planner uses. */
async function readHeaders(
  filePath: string,
): Promise<{ image: ImageHeader | null; video: VideoHeader | null }> {
  const handle = await open(filePath, 'r');
  try {
    const read: ByteReader = async (offset, length) => {
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buffer, 0, length, offset);
      return buffer.subarray(0, bytesRead);
    };
    const { size } = await handle.stat();
    const image = readImageHeader(await read(0, Math.min(size, IMAGE_HEADER_BYTES)));
    return { image, video: image ? null : await readVideoHeader(read, size) };
  } finally {
    await handle.close();
  }
}

function frameRateOf(value: string | undefined): number | null {
  const [count, seconds] = (value ?? '').split('/').map(Number);
  return count && seconds ? count / seconds : null;
}

/** True when the frames are stored a quarter turn away from how they are shown. */
function isSideways(stream: FfprobeStream): boolean {
  const rotation =
    stream.side_data_list?.find((entry) => typeof entry.rotation === 'number')?.rotation ??
    Number(stream.tags?.rotate ?? 0);
  return Math.abs(Math.round(rotation / 90)) % 2 === 1;
}

function firstContainer(formatName: string | undefined): string {
  return (formatName ?? '').split(',')[0]?.trim().toLowerCase() ?? '';
}

function numberOf(value: string | undefined): number | null {
  if (!value) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

async function runFfprobe(filePath: string, demuxer: string | null): Promise<FfprobeOutput> {
  let stdout: string;
  // Resolved to an absolute path: a PATH without /usr/bin must not read as a
  // missing package (see `tools.ts`).
  const command = await mediaToolCommand('ffprobe');
  try {
    const result = await execFileAsync(
      command,
      [
        '-v',
        'error',
        '-print_format',
        'json',
        '-show_format',
        '-show_streams',
        ...(demuxer ? ['-f', demuxer] : []),
        filePath,
      ],
      { timeout: PROBE_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024 },
    );
    stdout = result.stdout;
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & { killed?: boolean; stderr?: string };
    if (failure.code === 'ENOENT') {
      // The client gets one sentence; the operator gets the facts that tell the
      // two causes apart — a binary that is not in the image (the spawn used the
      // bare name) and one that is there but cannot be executed (an absolute
      // path, ENOENT because a shared library is missing or the file vanished).
      diagnosticEvent(
        'media.ffprobe_unavailable',
        {
          command,
          resolved: command.startsWith('/'),
          code: failure.code,
          syscall: failure.syscall,
          execPath: process.execPath,
          path: process.env.PATH ?? null,
        },
        'error',
      );
      throw unavailable('This server cannot read media files: ffprobe is not installed.');
    }
    if (failure.killed) {
      throw badRequest('That file took too long to inspect. Try a smaller file.');
    }
    // ffprobe's own words, one line, with the server path removed.
    const detail = (failure.stderr ?? '')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(-1)[0]
      ?.replaceAll(filePath, 'the file');
    throw badRequest(
      detail
        ? `That file is not an image or a video we can read (${detail.slice(0, 160)}).`
        : 'That file is not an image or a video we can read.',
    );
  }

  try {
    return JSON.parse(stdout) as FfprobeOutput;
  } catch {
    throw badRequest('That file is not an image or a video we can read.');
  }
}

/**
 * Reads what the file really is. Anything that is neither a still image nor a
 * video (a PDF, a zip, an audio file) is rejected with a user-readable message.
 */
export async function probeMedia(filePath: string): Promise<ProbeResult> {
  const output = await runFfprobe(filePath, await sniffImageDemuxer(filePath));
  const streams = output.streams ?? [];

  // Cover art is a video stream too; it must not make an MP3 look like a video.
  const videoStream = streams.find(
    (stream) => stream.codec_type === 'video' && stream.disposition?.attached_pic !== 1,
  );
  const audioStream = streams.find((stream) => stream.codec_type === 'audio');

  if (!videoStream) {
    throw badRequest(
      audioStream
        ? 'That file is audio only. Upload an image or a video.'
        : 'That file is not an image or a video.',
    );
  }

  const codec = (videoStream.codec_name ?? '').toLowerCase();
  const container = firstContainer(output.format?.format_name);
  const looksLikeImage =
    IMAGE_CONTAINERS.has(container) ||
    (codec in IMAGE_CODECS && !MOVIE_CONTAINERS.has(container));

  const width = typeof videoStream.width === 'number' && videoStream.width > 0 ? videoStream.width : null;
  const height =
    typeof videoStream.height === 'number' && videoStream.height > 0 ? videoStream.height : null;

  // No dimensions means no real picture: a PDF or a text file renamed `.jpg`
  // reaches this point as a 0×0 "frame" guessed from the extension.
  if (!width || !height) {
    throw badRequest('That file is not an image or a video we can read.');
  }

  if (looksLikeImage) {
    const mimeType = IMAGE_CODECS[codec] ?? IMAGE_CONTAINER_MIME[container];
    if (!mimeType) {
      throw badRequest(
        `That image is ${codec || container || 'an unknown format'}, which no platform takes. Use JPEG, PNG, WebP or GIF.`,
      );
    }
    const { image } = await readHeaders(filePath);
    return {
      kind: 'image',
      mimeType,
      // ffprobe reports the stored pixels; the header also knows the orientation.
      width: image?.width ?? width,
      height: image?.height ?? height,
      durationSec: null,
      videoCodec: codec || null,
      audioCodec: null,
      details: NO_DETAILS,
    };
  }

  const mimeType =
    VIDEO_CONTAINER_MIME[container] ?? (MOVIE_CONTAINERS.has(container) ? 'video/mp4' : null);
  if (!mimeType) {
    throw badRequest(
      `That file is ${container || 'an unknown format'}, which we cannot publish. Use MP4, MOV or WebM.`,
    );
  }

  const { video } = await readHeaders(filePath);
  const sideways = isSideways(videoStream);
  return {
    kind: 'video',
    // ffprobe has one name for MP4 and MOV and one for WebM and Matroska; the
    // header says which of the two it is, and platforms treat them differently.
    mimeType: video?.mimeType ?? mimeType,
    width: sideways ? height : width,
    height: sideways ? width : height,
    durationSec: numberOf(output.format?.duration) ?? numberOf(videoStream.duration),
    videoCodec: codec || null,
    audioCodec: (audioStream?.codec_name ?? '').toLowerCase() || null,
    details: {
      fps: frameRateOf(videoStream.avg_frame_rate),
      audioChannels: audioStream?.channels ?? null,
      audioSampleRate: numberOf(audioStream?.sample_rate),
      indexFirst: video?.moovFirst ?? null,
      fragmented: video?.fragmented ?? false,
    },
  };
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
