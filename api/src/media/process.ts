/**
 * Rendering, with ffmpeg only.
 *
 * One uploaded file becomes one file per platform shape: JPEG for images (q≈3,
 * EXIF rotation applied, long edge bounded, sRGB), H.264/AAC MP4 for video
 * (faststart, yuv420p, long edge bounded). When the user chose a fit, the
 * output is padded (never cropped for "fit") or centre-cropped to the target
 * ratio; the mode is explicit, never inferred from the source.
 *
 * Scratch files live in MEDIA_TMP_DIR and are removed in a finally block, so a
 * failed conversion cannot leak a 200 MB intermediate.
 */

import { execFile } from 'node:child_process';
import { mkdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import type { RenderProfile } from '@kinsopa/shared';
import { env } from '../env.js';
import { ApiError, badRequest, unavailable } from '../lib/errors.js';
import { probeMedia } from './probe.js';
import { mediaToolCommand, type MediaToolName } from './tools.js';

const execFileAsync = promisify(execFile);

const IMAGE_TIMEOUT_MS = 60_000;
const VIDEO_TIMEOUT_MS = 10 * 60_000;

export type RatioMode = 'crop' | 'pad' | null;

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
    await execFileAsync(command, args, { timeout, maxBuffer: 16 * 1024 * 1024 });
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & { killed?: boolean; stderr?: string };
    if (failure.code === 'ENOENT') {
      throw unavailable(`This server cannot process media files: ${tool} is not installed.`);
    }
    if (failure.killed) {
      throw new ApiError(422, 'media_processing_timeout', 'That file took too long to process.');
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

/** Scale so the long edge is at most `maxEdge`, keeping the aspect ratio. */
function boundLongEdge(maxEdge: number): string {
  const edge = Math.max(2, Math.floor(maxEdge));
  return [
    `scale=w='min(${edge},iw)'`,
    `h='min(${edge},ih)'`,
    'force_original_aspect_ratio=decrease',
    'force_divisible_by=2',
    'flags=lanczos',
  ].join(':');
}

/**
 * Crop or pad to `ratio` (width / height). Crop keeps the centre; pad adds a
 * canvas in `padColor` and never removes a pixel of the source.
 */
function ratioFilter(ratio: number, mode: Exclude<RatioMode, null>, padColor: string): string {
  const r = ratio.toFixed(6);
  if (mode === 'crop') {
    return [
      `crop=w='trunc(min(iw,ih*${r})/2)*2'`,
      `h='trunc(min(ih,iw/${r})/2)*2'`,
      `x='(iw-ow)/2'`,
      `y='(ih-oh)/2'`,
    ].join(':');
  }
  return [
    `pad=w='trunc(max(iw,ih*${r})/2)*2'`,
    `h='trunc(max(ih,iw/${r})/2)*2'`,
    `x='(ow-iw)/2'`,
    `y='(oh-ih)/2'`,
    `color=${padColor}`,
  ].join(':');
}

function filterChain(profile: RenderProfile, mode: RatioMode, padColor: string): string {
  // Ratio first, then bound the long edge: padding at full resolution and
  // scaling afterwards keeps the output inside the profile's pixel budget.
  const filters: string[] = [];
  if (profile.targetRatio !== null && mode !== null) {
    filters.push(ratioFilter(profile.targetRatio, mode, padColor));
  }
  filters.push(boundLongEdge(profile.maxEdge));
  // Square pixels, so the player does not stretch a cropped frame.
  filters.push('setsar=1');
  return filters.join(',');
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

/**
 * One JPEG for one render profile. EXIF rotation is applied (ffmpeg's default,
 * made explicit), then the long edge is bounded, then the ratio is fitted when
 * the profile asks for it and the caller chose a mode.
 */
export async function renderImage(input: {
  sourcePath: string;
  outPath: string;
  profile: RenderProfile;
  mode?: RatioMode;
}): Promise<RenderedImage> {
  const { profile } = input;
  const mode: RatioMode =
    input.mode !== undefined
      ? input.mode
      : profile.targetRatio !== null
        ? profile.padToRatio
          ? 'pad'
          : 'crop'
        : null;

  const source = await prepareImageSource(input.sourcePath);
  try {
    await mkdir(path.dirname(input.outPath), { recursive: true });
    await run(
      'ffmpeg',
      [
        '-y',
        '-hide_banner',
        '-nostdin',
        '-loglevel',
        'error',
        // Rotation metadata is applied to the pixels, not carried over.
        '-autorotate',
        '1',
        '-i',
        source.path,
        '-map',
        '0:v:0',
        '-frames:v',
        '1',
        '-vf',
        filterChain(profile, mode, 'white'),
        '-q:v',
        '3',
        '-pix_fmt',
        'yuvj420p',
        // sRGB-ish tagging: JPEG viewers expect it and Instagram re-encodes to it.
        '-colorspace',
        'bt709',
        '-color_primaries',
        'bt709',
        '-color_trc',
        'iec61966-2-1',
        '-map_metadata',
        '-1',
        input.outPath,
      ],
      IMAGE_TIMEOUT_MS,
    );

    const rendered = await probeMedia(input.outPath);
    return {
      width: rendered.width ?? 0,
      height: rendered.height ?? 0,
      sizeBytes: await fileSize(input.outPath),
    };
  } finally {
    await source.cleanup();
  }
}

/**
 * One H.264/AAC MP4 for one render profile. Data and subtitle streams are
 * dropped, metadata is not copied, and the file is written for progressive
 * playback (`+faststart`).
 */
export async function renderVideo(input: {
  sourcePath: string;
  outPath: string;
  profile: RenderProfile;
  mode: RatioMode;
}): Promise<RenderedVideo> {
  const { profile } = input;
  await mkdir(path.dirname(input.outPath), { recursive: true });

  await run(
    'ffmpeg',
    [
      '-y',
      '-hide_banner',
      '-nostdin',
      '-loglevel',
      'error',
      '-i',
      input.sourcePath,
      '-map',
      '0:v:0',
      // Audio is kept when there is any; data/subtitle/metadata streams are not.
      '-map',
      '0:a:0?',
      '-dn',
      '-sn',
      '-vf',
      filterChain(profile, input.mode, 'black'),
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '23',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      '-c:a',
      'aac',
      '-b:a',
      '128k',
      '-ac',
      '2',
      '-ar',
      '48000',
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
