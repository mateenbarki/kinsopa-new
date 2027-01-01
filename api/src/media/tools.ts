/**
 * Availability of the external media binaries (ffmpeg, ffprobe).
 *
 * Both are called by the upload pipeline: ffprobe decides what a file really is
 * and ffmpeg renders the per-platform shapes. They live in the API image, not in
 * node_modules, so a misbuilt image only shows up when the first upload fails.
 * Checking once at startup turns that into a clear log line (and a field on
 * /healthz).
 */

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const TOOL_CHECK_TIMEOUT_MS = 5_000;

export type MediaToolName = 'ffmpeg' | 'ffprobe';

export interface MediaToolStatus {
  available: boolean;
  version: string | null;
}

export type MediaToolsStatus = Record<MediaToolName, MediaToolStatus>;

async function checkTool(name: MediaToolName): Promise<MediaToolStatus> {
  try {
    const { stdout } = await execFileAsync(name, ['-version'], {
      timeout: TOOL_CHECK_TIMEOUT_MS,
      maxBuffer: 1024 * 1024,
    });
    const firstLine = stdout.split('\n')[0]?.trim() ?? '';
    const version = firstLine.match(/^(\S+) version (\S+)/)?.[2] ?? null;
    return { available: true, version };
  } catch {
    return { available: false, version: null };
  }
}

/** Runs both binaries once and reports what is on PATH. */
export async function checkMediaTools(): Promise<MediaToolsStatus> {
  const [ffmpeg, ffprobe] = await Promise.all([checkTool('ffmpeg'), checkTool('ffprobe')]);
  return { ffmpeg, ffprobe };
}

let cached: MediaToolsStatus | null = null;

/** The result of the last startup check, or null before it has run. */
export function mediaToolsSnapshot(): MediaToolsStatus | null {
  return cached;
}

/** Runs the check and caches it for /healthz. */
export async function refreshMediaTools(): Promise<MediaToolsStatus> {
  cached = await checkMediaTools();
  return cached;
}
