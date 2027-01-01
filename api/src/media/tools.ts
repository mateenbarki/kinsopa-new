/**
 * Availability of the external media binaries (ffmpeg, ffprobe).
 *
 * Both are called by the upload pipeline: ffprobe decides what a file really is
 * and ffmpeg renders the per-platform shapes. They live in the API image, not in
 * node_modules, so a misbuilt image only shows up when the first upload fails.
 * Checking once at startup turns that into a clear log line (and fields on
 * /healthz).
 *
 * The binaries are located by absolute path, not by bare name. A container whose
 * `PATH` does not contain `/usr/bin` — an overridden environment, a supervisor
 * that resets it — still has the files installed; calling `ffprobe` there fails
 * with ENOENT and looks exactly like a missing package. The lookup below asks the
 * shell first (`command -v`, the same answer an operator gets) and then the
 * usual install directories, so "not on PATH" and "not in the image" stay
 * distinguishable: the reported path is null only in the second case.
 */

import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const TOOL_CHECK_TIMEOUT_MS = 5_000;

export type MediaToolName = 'ffmpeg' | 'ffprobe';

export interface MediaToolStatus {
  available: boolean;
  version: string | null;
  /** Where the binary was found; null when it is nowhere on this host. */
  path: string | null;
  /**
   * Why the check failed, when it did. `not_found` with `path: null` means the
   * binary is not in the image; an errno such as `ENOENT` or `EACCES` with a
   * `path` means it is there but cannot be executed (a missing shared library
   * reports `ENOENT` too, which is why the two are reported separately).
   */
  error: string | null;
}

/** Where to look when `PATH` does not resolve a binary. Injectable for tests. */
export interface LocateOptions {
  searchDirs?: readonly string[];
}

export type MediaToolsStatus = Record<MediaToolName, MediaToolStatus>;

/**
 * Where the OS packages put the binaries when `PATH` does not say so. Alpine and
 * Debian both use `/usr/bin`; the rest are the other conventional locations.
 */
const FALLBACK_DIRS = ['/usr/bin', '/usr/local/bin', '/bin', '/usr/local/sbin', '/sbin'];

/**
 * `command -v` in a shell, then the fixed locations. The shell is called by
 * absolute path because the lookup must not itself depend on `PATH`.
 */
async function locateTool(name: MediaToolName, options: LocateOptions = {}): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync('/bin/sh', ['-c', `command -v ${name}`], {
      timeout: TOOL_CHECK_TIMEOUT_MS,
      maxBuffer: 1024 * 1024,
    });
    const found = stdout.split('\n')[0]?.trim() ?? '';
    // An alias or a builtin answers with a bare word; only a path is executable here.
    if (found.startsWith('/')) return found;
  } catch {
    // No shell, or nothing on PATH: the fixed locations below still apply.
  }

  for (const dir of options.searchDirs ?? FALLBACK_DIRS) {
    const candidate = path.join(dir, name);
    try {
      await access(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Not installed here.
    }
  }
  return null;
}

async function checkTool(name: MediaToolName, options: LocateOptions = {}): Promise<MediaToolStatus> {
  const resolved = await locateTool(name, options);
  if (!resolved) return { available: false, version: null, path: null, error: 'not_found' };

  try {
    const { stdout } = await execFileAsync(resolved, ['-version'], {
      timeout: TOOL_CHECK_TIMEOUT_MS,
      maxBuffer: 1024 * 1024,
    });
    const firstLine = stdout.split('\n')[0]?.trim() ?? '';
    const version = firstLine.match(/^(\S+) version (\S+)/)?.[2] ?? null;
    return { available: true, version, path: resolved, error: null };
  } catch (error) {
    // Found but not runnable: a broken binary, a file that is not executable, or
    // a shared library missing from the image. The errno names which.
    const failure = error as NodeJS.ErrnoException;
    return { available: false, version: null, path: resolved, error: failure.code ?? 'not_runnable' };
  }
}

/** Runs both binaries once and reports what is on this host. */
export async function checkMediaTools(options: LocateOptions = {}): Promise<MediaToolsStatus> {
  const [ffmpeg, ffprobe] = await Promise.all([
    checkTool('ffmpeg', options),
    checkTool('ffprobe', options),
  ]);
  return { ffmpeg, ffprobe };
}

/** Paths already resolved, so a probe or a render does not repeat the lookup. */
const located = new Map<MediaToolName, string | null>();

/**
 * The absolute path to run a media tool with. Falls back to the bare name when
 * the tool was not found, so the caller keeps its own "not installed" message
 * instead of a path that never existed.
 */
export async function mediaToolCommand(name: MediaToolName): Promise<string> {
  // A failed lookup is not remembered: a binary that was not visible at one
  // moment must not make every later call report it as "not installed".
  const known = located.get(name);
  if (known) return known;
  const resolved = await locateTool(name);
  located.set(name, resolved);
  return resolved ?? name;
}

let cached: MediaToolsStatus | null = null;

/** The result of the last startup check, or null before it has run. */
export function mediaToolsSnapshot(): MediaToolsStatus | null {
  return cached;
}

/** Runs the check and caches it for /healthz and for `mediaToolCommand`. */
export async function refreshMediaTools(): Promise<MediaToolsStatus> {
  cached = await checkMediaTools();
  located.set('ffmpeg', cached.ffmpeg.path);
  located.set('ffprobe', cached.ffprobe.path);
  return cached;
}

/** Forgets the cached lookup. Only for tests that change `PATH`. */
export function resetMediaToolCache(): void {
  cached = null;
  located.clear();
}
