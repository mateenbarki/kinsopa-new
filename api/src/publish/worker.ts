import { randomBytes } from 'node:crypto';
import { hostname } from 'node:os';
import type { FastifyBaseLogger } from 'fastify';
import { env } from '../env.js';
import { describeDatabaseError } from '../db/errors.js';
import { redact } from '../media/r2-errors.js';
import {
  activeJobCount,
  pollProcessingJobs,
  reviewStalledJobs,
  runDueJobs,
  type JobLogger,
} from './engine.js';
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
 * Four properties matter more than throughput:
 *
 * - **Ticks never overlap.** A slow provider call cannot make the next tick
 *   start a second copy of the same work.
 * - **The loop never dies.** Every error is logged and swallowed; a bad job or a
 *   provider outage must not stop the queue.
 * - **Publishing waits for nothing else.** Media housekeeping runs beside the ticks, so
 *   storage that does not answer cannot hold posts back.
 * - **It stops cleanly.** `stopWorker` clears the interval, claims nothing more and waits
 *   for the work in flight, so a deploy cannot kill a half-finished attempt.
 */

const BATCH_SIZE = 5;
/** Files are looked at every half hour, not every tick. */
const CLEANUP_INTERVAL_MS = 30 * 60 * 1000;
/** An idle worker says it is alive once a minute, not every two seconds. */
const HEARTBEAT_MS = 60_000;

/** Tells the log lines of two containers apart during a deploy. */
const INSTANCE_ID = `${hostname()}-${process.pid}-${randomBytes(3).toString('hex')}`;

let timer: ReturnType<typeof setInterval> | null = null;
let inFlight: Promise<void> | null = null;
let housekeeping: Promise<void> | null = null;
let stopping = false;
let lastCleanupAt = 0;
let lastHeartbeatAt = 0;
let lastSuccessfulTick: string | null = null;
let lastError: { at: string; step: string; error: string } | null = null;

/** The worker as `/healthz` shows it: states and times, never a message or an id. */
export function workerSnapshot() {
  return {
    enabled: env.WORKER_ENABLED,
    started: timer !== null,
    lastSuccessfulTick,
    activeJobs: activeJobCount(),
    lastError,
  };
}

function toJobLogger(log: FastifyBaseLogger): JobLogger {
  const line = (extra?: Record<string, unknown>) => ({ ...extra, workerId: INSTANCE_ID });
  return {
    info: (msg, extra) => log.info(line(extra), msg),
    warn: (msg, extra) => log.warn(line(extra), msg),
    error: (msg, extra) => log.error(line(extra), msg),
  };
}

/** The kind of error and its code. `/healthz` is public, and a message can quote SQL or hosts. */
function errorLabel(error: unknown): string {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current && typeof current === 'object'; depth += 1) {
    const { code, cause } = current as { code?: unknown; cause?: unknown };
    if (typeof code === 'string' && /^\w{1,40}$/.test(code)) return `Error ${code}`;
    current = cause;
  }
  return error instanceof Error ? error.name : 'unknown error';
}

/** Runs one part of the work. A failure is recorded and the other parts still run. */
async function step<T>(name: string, log: JobLogger, work: () => Promise<T>): Promise<T | null> {
  try {
    return await work();
  } catch (error) {
    lastError = { at: new Date().toISOString(), step: name, error: errorLabel(error) };
    log.error('publish.worker_error', {
      step: name,
      message: redact(error instanceof Error ? error.message : 'unknown error').slice(0, 300),
      ...describeDatabaseError(error),
      now: lastError.at,
    });
    return null;
  }
}

async function tick(log: JobLogger): Promise<void> {
  const startedAt = Date.now();
  const published = await step('publish due jobs', log, () =>
    runDueJobs(BATCH_SIZE, log, () => stopping),
  );
  const polled = await step('poll providers', log, () => pollProcessingJobs(BATCH_SIZE, log));

  const now = Date.now();
  const succeeded = published !== null && polled !== null;
  if (succeeded) lastSuccessfulTick = new Date(now).toISOString();
  if (published || polled || now - lastHeartbeatAt >= HEARTBEAT_MS) {
    lastHeartbeatAt = now;
    log.info('publish.worker_tick', {
      succeeded,
      jobsRun: published,
      jobsPolled: polled,
      elapsedMs: now - startedAt,
      now: new Date(now).toISOString(),
    });
  }

  if (!stopping && !housekeeping && now - lastCleanupAt >= CLEANUP_INTERVAL_MS) {
    lastCleanupAt = now;
    housekeeping = housekeep(log).finally(() => {
      housekeeping = null;
    });
  }
}

async function housekeep(log: JobLogger): Promise<void> {
  await step('review stalled jobs', log, () => reviewStalledJobs(log));
  await step('inspect scheduled media', log, () => inspectScheduledAssets());
  await step('sweep media', log, () => sweepMedia(log));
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

/** Starts a tick unless one is still running; that one stays what `stopWorker` waits for. */
function runTick(log: JobLogger): void {
  if (inFlight) return;
  inFlight = tick(log).finally(() => {
    inFlight = null;
  });
}

/** Starts the loop. Calling it twice is a no-op. */
export function startWorker(log: FastifyBaseLogger): void {
  if (timer) return;
  const jobLog = toJobLogger(log);
  stopping = false;
  lastCleanupAt = 0;
  lastHeartbeatAt = 0;

  timer = setInterval(() => runTick(jobLog), env.WORKER_INTERVAL_MS);
  // The HTTP listener keeps the process alive; the interval must not.
  timer.unref?.();

  jobLog.info('publish.worker_started', {
    intervalMs: env.WORKER_INTERVAL_MS,
    now: new Date().toISOString(),
  });

  // Drain whatever is already due instead of waiting for the first interval.
  runTick(jobLog);
}

/** Stops the loop and waits for the work in flight, so nothing is cut in half. */
export async function stopWorker(log?: FastifyBaseLogger): Promise<void> {
  if (!timer) return;
  clearInterval(timer);
  timer = null;
  stopping = true;
  const startedAt = Date.now();
  // In this order: a tick that is ending may still start the housekeeping.
  await inFlight;
  await housekeeping;
  if (log) {
    toJobLogger(log).info('publish.worker_stopped', {
      elapsedMs: Date.now() - startedAt,
      now: new Date().toISOString(),
    });
  }
}
