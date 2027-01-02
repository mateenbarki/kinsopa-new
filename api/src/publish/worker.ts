import type { FastifyBaseLogger } from 'fastify';
import { env } from '../env.js';
import { pollProcessingJobs, reviewStalledJobs, runDueJobs, type JobLogger } from './engine.js';
import { inspectScheduledAssets } from '../services/media.js';
import { cleanupAssets, cleanupReport } from './media-cleanup.js';
import { sweepTempMedia } from './media-lifecycle.js';

/**
 * The in-process publishing worker.
 *
 * A plain interval, not a queue framework: the jobs already live in Postgres
 * (`publish_jobs`), claiming is `FOR UPDATE SKIP LOCKED`, and one API process
 * runs beside them. That keeps the deploy a single service and still lets the
 * worker move to its own process later by starting this module alone.
 *
 * Three properties matter more than throughput:
 *
 * - **Ticks never overlap.** A slow provider call cannot make the next tick
 *   start a second copy of the same work.
 * - **The loop never dies.** Every error is logged and swallowed; a bad job or a
 *   provider outage must not stop the queue.
 * - **It stops cleanly.** `stopWorker` clears the interval and waits for the
 *   tick in flight, so a deploy cannot kill a half-finished attempt.
 */

const BATCH_SIZE = 5;
/** Files are looked at every half hour, not every tick. */
const CLEANUP_INTERVAL_MS = 30 * 60 * 1000;

let timer: ReturnType<typeof setInterval> | null = null;
let inFlight: Promise<void> | null = null;
let ticking = false;
let lastCleanupAt = 0;

function toJobLogger(log: FastifyBaseLogger): JobLogger {
  return {
    info: (msg, extra) => log.info(extra ?? {}, msg),
    warn: (msg, extra) => log.warn(extra ?? {}, msg),
    error: (msg, extra) => log.error(extra ?? {}, msg),
  };
}

async function tick(log: JobLogger): Promise<void> {
  await runDueJobs(BATCH_SIZE, log);
  await pollProcessingJobs(BATCH_SIZE, log);

  if (Date.now() - lastCleanupAt >= CLEANUP_INTERVAL_MS) {
    lastCleanupAt = Date.now();
    await reviewStalledJobs(log);
    await inspectScheduledAssets();
    await sweepMedia(log);
  }
}

/**
 * The periodic media sweep: deletions that are still owed, old temporary copies and, only
 * when it is switched on, uploaded files nothing needs any more. Switched off, the log
 * says what it would have removed.
 */
async function sweepMedia(log: JobLogger): Promise<void> {
  const objects = await sweepTempMedia();
  const assets = await cleanupAssets();
  if (assets > 0 || objects.deleted > 0 || objects.failed > 0) {
    log.info('media cleanup sweep finished', {
      assets,
      storedObjects: objects.deleted,
      deleteFailures: objects.failed,
      releasedHolds: objects.released,
    });
  }
  if (!env.MEDIA_CLEANUP_ENABLED) {
    const { removable, kept } = await cleanupReport();
    log.info('media cleanup is off; this is what it would remove', { removable, kept });
  }
}

async function runTick(log: JobLogger): Promise<void> {
  if (ticking) return;
  ticking = true;
  try {
    await tick(log);
  } catch (error) {
    log.error('worker tick failed', {
      message: error instanceof Error ? error.message : 'unknown error',
    });
  } finally {
    ticking = false;
  }
}

/** Starts the loop. Calling it twice is a no-op. */
export function startWorker(log: FastifyBaseLogger): void {
  if (timer) return;
  const jobLog = toJobLogger(log);
  lastCleanupAt = 0;

  timer = setInterval(() => {
    inFlight = runTick(jobLog);
  }, env.WORKER_INTERVAL_MS);
  // The HTTP listener keeps the process alive; the interval must not.
  timer.unref?.();

  log.info({ intervalMs: env.WORKER_INTERVAL_MS }, 'publishing worker started');

  // Drain whatever is already due instead of waiting for the first interval.
  inFlight = runTick(jobLog);
}

/** Stops the loop and waits for the tick in flight, so nothing is cut in half. */
export async function stopWorker(): Promise<void> {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
  const pending = inFlight;
  inFlight = null;
  if (pending) {
    try {
      await pending;
    } catch {
      // The tick logs its own failures; stopping must not throw.
    }
  }
}
