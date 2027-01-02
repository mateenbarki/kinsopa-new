/**
 * Server-side conversion, with ffmpeg: the exception, not the normal path.
 *
 * The browser converts what a platform needs before it uploads. This is for files
 * it could not convert and for posts that were prepared before it did. What to
 * produce is decided by the shared planner (`planMedia`); nothing here picks a
 * size, a ratio or a codec of its own.
 *
 * Scratch files live in MEDIA_TMP_DIR and are removed in a finally block, so a
 * failed conversion cannot leak a 200 MB intermediate.
 */

import { execFile } from 'node:child_process';
import { mkdir, open, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import {
  IMAGE_HEADER_BYTES,
  readImageHeader,
  type ImageProfile,
  type OutputProfile,
  type VideoProfile,
} from '@kinsopa/shared';
import { env } from '../env.js';
import { ApiError, badRequest, unavailable } from '../lib/errors.js';
import { probeMedia } from './probe.js';
import { mediaToolCommand, type MediaToolName } from './tools.js';

const execFileAsync = promisify(execFile);

const IMAGE_TIMEOUT_MS = 60_000;
const VIDEO_TIMEOUT_MS = 10 * 60_000;

export interface RenderedImage {
  width: number;
  height: number;
  sizeBytes: number;
}

export interface RenderedVideo {
  width: number;
  height: number;
  durationSec: number | null;
  sizeBytes: number;
}

/**
 * Runs a media tool and turns a non-zero exit into a user-readable ApiError.
 * `ffmpeg` is looked up once and called by absolute path, so a PATH without
 * /usr/bin is not mistaken for a missing package.
 */
async function run(
  tool: MediaToolName | 'heif-convert',
  args: string[],
  timeout: number,
): Promise<void> {
  // ffmpeg and ffprobe are always resolved to an absolute path: a bare name here
  // is what makes a present-but-unresolvable tool look like a missing package.
  // `heif-convert` is optional and is only ever called by name.
  const command = tool === 'heif-convert' ? tool : await mediaToolCommand(tool);
  try {
    const running = execFileAsync(command, args, { timeout, maxBuffer: 16 * 1024 * 1024 });
    // If the container runs out of memory, the kernel should stop this conversion and
    // not the API. Only Linux has the file, and nothing depends on it being there.
    writeFile(`/proc/${running.child.pid}/oom_score_adj`, '1000').catch(() => undefined);
    await running;
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & {
      killed?: boolean;
      signal?: string;
      stderr?: string;
    };
    if (failure.code === 'ENOENT') {
      throw unavailable(`This server cannot process media files: ${tool} is not installed.`);
    }
    if (failure.killed) {
      throw new ApiError(422, 'media_processing_timeout', 'That file took too long to process.');
    }
    if (failure.signal === 'SIGKILL') {
      throw new ApiError(
        422,
        'conversion_unavailable',
        'This file needs more memory than this server has. Export it at a lower resolution and post it again.',
      );
    }
    const tail = (failure.stderr ?? '')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(-3)
      .join(' ')
      .slice(-400);
    throw new ApiError(
      422,
      'media_processing_failed',
      tail
        ? `We could not process that file: ${tail}`
        : 'We could not process that file. Try exporting it again.',
    );
  }
}

async function fileSize(filePath: string): Promise<number> {
  const info = await stat(filePath);
  return info.size;
}

interface ScratchImage {
  path: string;
  cleanup: () => Promise<void>;
}

/**
 * HEIC/HEIF is not something ffmpeg decodes in this image, so it is handed to
 * `heif-convert` first. Absent tool means an honest message, never a broken file
 * passed through to the platforms.
 */
async function prepareImageSource(sourcePath: string): Promise<ScratchImage> {
  const probe = await probeMedia(sourcePath);
  if (probe.mimeType !== 'image/heic') {
    return { path: sourcePath, cleanup: async () => {} };
  }

  const workDir = path.join(env.MEDIA_TMP_DIR, `heic-${randomUUID()}`);
  await mkdir(workDir, { recursive: true });
  const converted = path.join(workDir, 'source.png');
  const cleanup = async () => {
    await rm(workDir, { recursive: true, force: true });
  };

  try {
    await run('heif-convert', ['-q', '95', sourcePath, converted], IMAGE_TIMEOUT_MS);
  } catch (error) {
    await cleanup();
    if (error instanceof ApiError && error.code === 'unavailable') {
      throw badRequest('HEIC images are not supported on this server yet — export it as JPEG.');
    }
    throw badRequest('HEIC images are not supported on this server yet — export it as JPEG.');
  }

  return { path: converted, cleanup };
}

/** ffmpeg filters that turn stored pixels upright, by EXIF orientation. */
const UPRIGHT: Record<number, string> = {
  2: 'hflip',
  3: 'hflip,vflip',
  4: 'vflip',
  5: 'transpose=0',
  6: 'transpose=1',
  7: 'transpose=3',
  8: 'transpose=2',
};

async function orientationOf(filePath: string): Promise<number> {
  const handle = await open(filePath, 'r');
  try {
    const buffer = Buffer.alloc(IMAGE_HEADER_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return readImageHeader(buffer.subarray(0, bytesRead))?.orientation ?? 1;
  } finally {
    await handle.close();
  }
}

/** Places the source in a `width`×`height` frame: cropped to fill it, or inside it. */
function placement(profile: OutputProfile): string {
  const { width, height, mode } = profile;
  if (mode === 'crop') {
    return (
      `scale=${width}:${height}:force_original_aspect_ratio=increase:flags=lanczos,` +
      `crop=${width}:${height}`
    );
  }
  if (mode === 'pad') {
    return `scale=${width}:${height}:force_original_aspect_ratio=decrease:flags=lanczos`;
  }
  return `scale=${width}:${height}:flags=lanczos`;
}

/** libjpeg quality steps: the first that fits the platform's size limit is used. */
const JPEG_QUALITY_STEPS = ['2', '5', '9', '15'];

/**
 * One JPEG for one profile. The orientation is applied to the pixels, and the
 * picture is laid over the profile's background, so transparent regions never come
 * out black.
 */
export async function renderImage(input: {
  sourcePath: string;
  outPath: string;
  profile: ImageProfile;
}): Promise<RenderedImage> {
  const { profile } = input;
  const source = await prepareImageSource(input.sourcePath);
  try {
    await mkdir(path.dirname(input.outPath), { recursive: true });
    const turn = UPRIGHT[await orientationOf(source.path)];
    const filters = [
      `[0:v]${turn ? `${turn},` : ''}${placement(profile)},format=rgba[picture]`,
      `color=${profile.background.replace('#', '0x')}:s=${profile.width}x${profile.height},format=rgba[back]`,
      '[back][picture]overlay=(W-w)/2:(H-h)/2:format=auto:shortest=1,setsar=1[out]',
    ].join(';');

    for (const quality of JPEG_QUALITY_STEPS) {
      await run(
        'ffmpeg',
        [
          '-y',
          '-hide_banner',
          '-nostdin',
          '-loglevel',
          'error',
          '-noautorotate',
          '-i',
          source.path,
          '-filter_complex',
          filters,
          '-map',
          '[out]',
          '-frames:v',
          '1',
          '-q:v',
          quality,
          '-pix_fmt',
          'yuvj420p',
          '-map_metadata',
          '-1',
          input.outPath,
        ],
        IMAGE_TIMEOUT_MS,
      );
      if ((await fileSize(input.outPath)) <= profile.maxBytes) break;
    }

    const sizeBytes = await fileSize(input.outPath);
    if (sizeBytes > profile.maxBytes) {
      throw new ApiError(422, 'media_too_large', 'That image is too large for this platform.');
    }
    const rendered = await probeMedia(input.outPath);
    return { width: rendered.width ?? 0, height: rendered.height ?? 0, sizeBytes };
  } finally {
    await source.cleanup();
  }
}

/**
 * The exceptional server-side video conversion. Only the streams the profile marks
 * are re-encoded; the rest is copied, so moving an index or changing a container
 * costs a file copy. Encoding is held to two threads to leave the API its memory.
 */
export async function renderVideo(input: {
  sourcePath: string;
  outPath: string;
  profile: VideoProfile;
}): Promise<RenderedVideo> {
  const { profile } = input;
  await mkdir(path.dirname(input.outPath), { recursive: true });

  const pad =
    profile.mode === 'pad'
      ? `,pad=${profile.width}:${profile.height}:(ow-iw)/2:(oh-ih)/2:color=black`
      : '';
  const bitrate = profile.videoBitrate ?? 5_000_000;
  const video =
    profile.video === 'copy'
      ? ['-c:v', 'copy']
      : [
          '-vf',
          `${placement(profile)}${pad},setsar=1`,
          ...(profile.fps ? ['-r', String(profile.fps)] : []),
          '-c:v',
          'libx264',
          '-preset',
          'veryfast',
          '-crf',
          '21',
          '-maxrate',
          String(bitrate),
          '-bufsize',
          String(bitrate * 2),
          '-pix_fmt',
          'yuv420p',
          '-threads',
          '2',
        ];
  const audio =
    profile.audio === 'copy'
      ? ['-c:a', 'copy']
      : ['-c:a', 'aac', '-b:a', '160k', '-ac', '2', '-ar', '48000'];

  await run(
    'ffmpeg',
    [
      '-y',
      '-hide_banner',
      '-nostdin',
      '-loglevel',
      'error',
      // The decoder too: by default it keeps a few frames for every core of the host.
      '-threads',
      '2',
      '-i',
      input.sourcePath,
      '-map',
      '0:v:0',
      // Audio is kept when there is any; data/subtitle/metadata streams are not.
      '-map',
      '0:a:0?',
      '-dn',
      '-sn',
      ...video,
      ...audio,
      '-movflags',
      '+faststart',
      '-map_metadata',
      '-1',
      '-map_chapters',
      '-1',
      '-max_muxing_queue_size',
      '1024',
      input.outPath,
    ],
    VIDEO_TIMEOUT_MS,
  );

  const rendered = await probeMedia(input.outPath);
  return {
    width: rendered.width ?? 0,
    height: rendered.height ?? 0,
    durationSec: rendered.durationSec,
    sizeBytes: await fileSize(input.outPath),
  };
}
