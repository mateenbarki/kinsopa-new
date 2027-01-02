/**
 * Deleting what is stored, and trying again until it is gone.
 *
 * Whether an uploaded file under `media/` is still needed is decided in
 * `asset-retention.ts`. Once it is not, its deletion is queued here in the same
 * transaction that removes its row, so a bucket that fails to answer is asked again.
 * Those deletions are never given up on: no lifecycle rule covers `media/`.
 *
 * `tmp/` holds copies that earlier versions of the API converted for a publishing job.
 * None are made any more; the ones that exist are still managed by the rules they were
 * made under:
 *
 * 1. **Acceptance is not consumption.** A job that is `processing` keeps its hold: the
 *    provider may still be downloading. Only a confirmed publish, a terminal failure or
 *    a cancellation releases it.
 * 2. **Nothing outlives its window.** Every copy carries `expires_at` and the bucket has
 *    a matching lifecycle rule. The sweep deletes at that age even if a destination still
 *    holds the copy, because Cloudflare deletes it at that age anyway.
 * 3. **Deletion is idempotent and retried.** A failed delete is recorded with an
 *    attempt count and a backoff; deleting an already-deleted key is not an error.
 */

import { and, eq, gt, inArray, ne, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { mediaAssets, mediaObjectRefs, mediaObjects } from '../db/schema.js';
import { env } from '../env.js';
import { countClassA, publishingMediaStore } from '../media/storage.js';
import { scrub } from './adapters/http.js';

export interface LifecycleLogger {
  info: (msg: string, extra?: Record<string, unknown>) => void;
  warn: (msg: string, extra?: Record<string, unknown>) => void;
}

const silent: LifecycleLogger = { info: () => undefined, warn: () => undefined };

const DELETE_BACKOFF_BASE_MS = 60_000;
const DELETE_BACKOFF_CAP_MS = 60 * 60_000;
/** A deleted row is kept this long as evidence, then dropped. */
const ROW_RETENTION_MS = 24 * 60 * 60_000;

/** Backoff before the next deletion attempt: 1 min, 2, 4 … capped at an hour. */
export function deleteBackoffMs(attempt: number): number {
  const safe = Number.isFinite(attempt) ? Math.max(0, Math.floor(attempt)) : 0;
  return Math.min(DELETE_BACKOFF_BASE_MS * 2 ** safe, DELETE_BACKOFF_CAP_MS);
}

export interface DeleteOutcome {
  deleted: number;
  failed: number;
}

export interface QueuedObject {
  id: string;
  key: string;
  attempts: number;
}

/**
 * Deletes each object from the store, recording what happened.
 *
 * The row is moved to `deleting` first, so a crash between the store call and the
 * row update leaves work the next sweep retries — the store's delete is
 * idempotent, so a second attempt on a missing key succeeds.
 */
export async function deleteQueuedObjects(
  rows: QueuedObject[],
  log: LifecycleLogger = silent,
): Promise<DeleteOutcome> {
  const outcome: DeleteOutcome = { deleted: 0, failed: 0 };

  for (const row of rows) {
    const now = new Date();
    await db
      .update(mediaObjects)
      .set({ state: 'deleting', updatedAt: now })
      .where(eq(mediaObjects.id, row.id));

    try {
      // Resolved per row, inside the try: a server without a bucket records a
      // retryable failure instead of aborting the whole sweep.
      await publishingMediaStore().deleteObject(row.key);
      countClassA();
      await db
        .update(mediaObjects)
        .set({ state: 'deleted', deletedAt: now, lastError: null, updatedAt: now })
        .where(eq(mediaObjects.id, row.id));
      outcome.deleted += 1;
    } catch (error) {
      const attempts = row.attempts + 1;
      const message = scrub(error instanceof Error ? error.message : 'unknown error');
      await db
        .update(mediaObjects)
        .set({
          state: 'failed',
          attempts,
          nextAttemptAt: new Date(now.getTime() + deleteBackoffMs(attempts)),
          lastError: message,
          updatedAt: now,
        })
        .where(eq(mediaObjects.id, row.id));
      outcome.failed += 1;
      log.warn('media delete failed', { objectId: row.id, attempts, message });
    }
  }

  return outcome;
}

/**
 * Objects no destination needs any more: nothing holds them, and no job of the
 * same post is still queued or running (it would reuse the object instead of
 * uploading it again).
 *
 * The sibling-job condition is what replaces a timer: a post that fans out to
 * seven platforms keeps its render until the last of those jobs has started and
 * finished, however far apart the queue runs them.
 */
function freeObjectRows(input: { ids?: string[]; limit: number }): Promise<QueuedObject[]> {
  const conditions = [
    eq(mediaObjects.state, 'stored'),
    gt(mediaObjects.expiresAt, new Date()),
    sql`not exists (select 1 from media_object_refs r where r.object_id = ${mediaObjects.id} and r.state = 'held')`,
    sql`(${mediaObjects.postId} is null or not exists (select 1 from publish_jobs j where j.post_id = ${mediaObjects.postId} and j.status in ('queued', 'running')))`,
  ];
  if (input.ids) conditions.push(inArray(mediaObjects.id, input.ids));

  return db
    .select({ id: mediaObjects.id, key: mediaObjects.key, attempts: mediaObjects.attempts })
    .from(mediaObjects)
    .where(and(...conditions))
    .orderBy(mediaObjects.createdAt)
    .limit(Math.max(1, input.limit));
}

/** Objects past their window, or deletions that are due for another attempt. */
async function dueDeletions(limit: number): Promise<QueuedObject[]> {
  const result = await db.execute(sql`
    select o.id, o.key, o.attempts
      from media_objects o
     where o.state in ('stored', 'deleting', 'failed')
       and (
         (o.state = 'stored' and o.expires_at <= now())
         or (
           o.state in ('deleting', 'failed')
           and coalesce(o.next_attempt_at, now()) <= now()
           and (o.attempts < ${env.R2_DELETE_MAX_ATTEMPTS} or o.key not like 'tmp/%')
         )
       )
     order by coalesce(o.next_attempt_at, o.expires_at) asc
     limit ${Math.max(1, limit)}
  `);
  return result.rows as unknown as QueuedObject[];
}

/**
 * Releases this job's holds, then deletes whatever nobody else still needs.
 * Called when a destination is finished with its media for good.
 */
export async function releaseJobObjects(
  jobId: string,
  log: LifecycleLogger = silent,
): Promise<number> {
  const now = new Date();
  const released = await db
    .update(mediaObjectRefs)
    .set({ state: 'released', releasedAt: now, updatedAt: now })
    .where(and(eq(mediaObjectRefs.publishJobId, jobId), eq(mediaObjectRefs.state, 'held')))
    .returning({ objectId: mediaObjectRefs.objectId });

  if (released.length === 0) return 0;

  const objectIds = [...new Set(released.map((row) => row.objectId))];
  const free = await freeObjectRows({ ids: objectIds, limit: objectIds.length });

  if (free.length > 0) {
    const outcome = await deleteQueuedObjects(free, log);
    if (outcome.deleted > 0) {
      log.info('temporary publishing media deleted', {
        jobId,
        deleted: outcome.deleted,
        failed: outcome.failed,
      });
    }
  }

  return released.length;
}

export interface SweepResult {
  released: number;
  deleted: number;
  failed: number;
  purged: number;
}

/**
 * The periodic sweep. Runs on the worker tick:
 *
 * 1. releases holds of jobs that have finished (a crashed worker cannot leave a
 *    hold behind forever);
 * 2. deletes objects whose window has closed, whatever still holds them;
 * 3. deletes objects nobody holds and no sibling job can reuse;
 * 4. retries deletions that failed, with backoff, up to `R2_DELETE_MAX_ATTEMPTS`;
 * 5. drops rows that are past their usefulness, and gives up on a `tmp/` deletion
 *    that exhausted its attempts — the lifecycle rule is the backstop there.
 */
export async function sweepTempMedia(
  log: LifecycleLogger = silent,
  limit = 50,
): Promise<SweepResult> {
  const now = new Date();
  const result: SweepResult = { released: 0, deleted: 0, failed: 0, purged: 0 };

  const released = await db.execute(sql`
    update media_object_refs r
       set state = 'released', released_at = now(), updated_at = now()
      from publish_jobs j
     where j.id = r.publish_job_id
       and r.state = 'held'
       and j.status in ('succeeded', 'failed', 'cancelled')
    returning r.id
  `);
  result.released = released.rows.length;

  const expired = await dueDeletions(limit);
  const free = await freeObjectRows({ limit });
  const targets = new Map<string, QueuedObject>();
  for (const row of [...expired, ...free]) targets.set(row.id, row);

  if (targets.size > 0) {
    const outcome = await deleteQueuedObjects([...targets.values()], log);
    result.deleted = outcome.deleted;
    result.failed = outcome.failed;
  }

  const purged = await db.execute(sql`
    delete from media_objects
     where (state = 'deleted' and coalesce(deleted_at, updated_at) < now() - (${ROW_RETENTION_MS} * interval '1 millisecond'))
        or (state = 'failed' and key like 'tmp/%' and attempts >= ${env.R2_DELETE_MAX_ATTEMPTS}
            and updated_at < now() - (${ROW_RETENTION_MS} * interval '1 millisecond'))
    returning id
  `);
  result.purged = purged.rows.length;

  return result;
}

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Queues the deletion of everything stored for one asset — the uploaded file and its
 * temporary copies — in the caller's transaction. Pass the result to
 * `deleteQueuedObjects` after the commit; whatever that misses, the sweep retries.
 */
export async function queueAssetObjects(
  tx: Transaction,
  asset: Pick<
    typeof mediaAssets.$inferSelect,
    'id' | 'workspaceId' | 'storageKey' | 'mime' | 'sizeBytes'
  >,
): Promise<QueuedObject[]> {
  const now = new Date();
  const queued = { state: 'deleting' as const, attempts: 0, nextAttemptAt: now, updatedAt: now };
  const fields = { id: mediaObjects.id, key: mediaObjects.key, attempts: mediaObjects.attempts };

  const copies = await tx
    .update(mediaObjects)
    .set(queued)
    .where(and(eq(mediaObjects.assetId, asset.id), ne(mediaObjects.state, 'deleted')))
    .returning(fields);
  const original = await tx
    .insert(mediaObjects)
    .values({
      workspaceId: asset.workspaceId,
      assetId: asset.id,
      key: asset.storageKey,
      profile: 'original',
      mime: asset.mime,
      sizeBytes: asset.sizeBytes,
      expiresAt: now,
      ...queued,
    })
    .onConflictDoUpdate({ target: mediaObjects.key, set: queued })
    .returning(fields);

  return [...copies.filter((row) => row.key !== asset.storageKey), ...original];
}

/**
 * Queues the deletion of every file of these workspaces, before their rows are
 * deleted with them. Once the rows are gone, nothing else knows the files exist.
 */
export async function queueWorkspaceObjects(
  tx: Transaction,
  workspaceIds: string[],
): Promise<void> {
  if (workspaceIds.length === 0) return;
  const now = new Date();
  await tx
    .update(mediaObjects)
    .set({ state: 'deleting', attempts: 0, nextAttemptAt: now, updatedAt: now })
    .where(and(inArray(mediaObjects.workspaceId, workspaceIds), ne(mediaObjects.state, 'deleted')));
  const assets = await tx
    .select()
    .from(mediaAssets)
    .where(inArray(mediaAssets.workspaceId, workspaceIds));
  for (const asset of assets) await queueAssetObjects(tx, asset);
}
