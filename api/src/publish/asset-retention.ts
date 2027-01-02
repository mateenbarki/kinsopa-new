/**
 * How long an uploaded file stays in the bucket.
 *
 * The bucket is temporary publishing storage. An upload is kept while any post may
 * still need it and removed as soon as none does:
 *
 * - a draft or a scheduled post that carries it, however far away its date is;
 * - a publishing job that is queued, running, waiting to retry or being confirmed
 *   by its platform;
 * - a destination that failed and can still be retried by hand, for
 *   `MEDIA_FAILED_RETENTION_HOURS`;
 * - a destination whose status says it is on its way, even if its job is not found.
 *
 * Nothing here is a timer on the file itself: one destination finishing never
 * removes a file another one is waiting for, and neither does a file's age.
 *
 * Files are only removed by themselves when `MEDIA_CLEANUP_ENABLED` is set, which it is
 * not by default. Removing one because the user asked for it does not depend on that.
 * `media-cleanup.ts` reports what would be removed, without removing it.
 *
 * Whoever attaches a file to a post locks its row first (`lockAssets`), and a
 * release locks it before asking whether it is used. The two can therefore never
 * interleave into a post that points at a deleted file.
 */

import { and, asc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { db } from '../db/client.js';
import { mediaAssets, postVariants } from '../db/schema.js';
import { env } from '../env.js';
import { badRequest } from '../lib/errors.js';
import {
  deleteQueuedObjects,
  queueAssetObjects,
  type LifecycleLogger,
  type QueuedObject,
} from './media-lifecycle.js';

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** SQL: some post points at the asset, whatever became of it. */
export function assetReferenced(assetId: SQL): SQL {
  return sql`exists (
    select 1 from post_variants v
     where v.media @> jsonb_build_array(jsonb_build_object('assetId', ${assetId}::text))
  )`;
}

/** SQL: some post may still need the asset's file. */
export function assetInUse(assetId: SQL): SQL {
  return sql`exists (
    select 1
      from post_variants v
      join posts p on p.id = v.post_id
     where v.media @> jsonb_build_array(jsonb_build_object('assetId', ${assetId}::text))
       and (
         (v.status = 'draft' and p.status not in ('published', 'partially_published'))
         or v.status in ('queued', 'publishing', 'processing')
         or exists (
           select 1 from publish_jobs j
            where j.variant_id = v.id and j.status in ('queued', 'running')
         )
         or (
           v.status in ('failed', 'needs_review')
           and v.updated_at > now() - make_interval(hours => ${env.MEDIA_FAILED_RETENTION_HOURS})
         )
       )
  )`;
}

/** The asset ids in a variant's `media` column. */
export function assetIdsOf(media: unknown): string[] {
  const items = Array.isArray(media) ? (media as { assetId?: unknown }[]) : [];
  return items.map((item) => item?.assetId).filter((id): id is string => typeof id === 'string');
}

/**
 * Holds the files a post is about to reference until the transaction ends, and
 * refuses when one of them is already gone.
 */
export async function lockAssets(tx: Transaction, assetIds: string[]): Promise<void> {
  const ids = [...new Set(assetIds)];
  if (ids.length === 0) return;
  const rows = await tx
    .select({ id: mediaAssets.id })
    .from(mediaAssets)
    .where(inArray(mediaAssets.id, ids))
    .orderBy(asc(mediaAssets.id))
    .for('share');
  if (rows.length !== ids.length) {
    throw badRequest('The files of this post were removed after it was sent. Add them again.');
  }
}

/**
 * Removes each asset that no post needs any more: its row, the uploaded file and
 * every temporary copy made from it. Assets still in use are left alone.
 *
 * The deletions are written down in the same transaction that removes the row, so a
 * bucket that does not answer leaves work for the sweep, not a forgotten file.
 */
export async function releaseAssets(assetIds: string[], log?: LifecycleLogger): Promise<number> {
  let released = 0;
  for (const assetId of new Set(assetIds)) {
    const objects = await db.transaction(async (tx): Promise<QueuedObject[] | null> => {
      const [asset] = await tx
        .select()
        .from(mediaAssets)
        .where(and(eq(mediaAssets.id, assetId), eq(mediaAssets.status, 'ready')))
        .for('update');
      if (!asset) return null;
      const used = await tx.execute(sql`select ${assetInUse(sql`${assetId}`)} as used`);
      if ((used.rows[0] as { used: boolean }).used) return null;

      const queued = await queueAssetObjects(tx, asset);
      await tx.delete(mediaAssets).where(eq(mediaAssets.id, assetId));
      return queued;
    });
    if (!objects) continue;
    released += 1;
    await deleteQueuedObjects(objects, log);
  }
  return released;
}

/**
 * Releases the files of one destination once its job has nothing left to do. Nobody asked
 * for this deletion, so it waits for automatic cleanup to be switched on.
 */
export async function releaseVariantAssets(
  variantId: string,
  log?: LifecycleLogger,
): Promise<number> {
  if (!env.MEDIA_CLEANUP_ENABLED) return 0;
  const [variant] = await db
    .select({ media: postVariants.media })
    .from(postVariants)
    .where(eq(postVariants.id, variantId))
    .limit(1);
  return variant ? releaseAssets(assetIdsOf(variant.media), log) : 0;
}
