/**
 * Automatic cleanup of uploaded files, and the report of what it would remove.
 *
 * A file qualifies for one of three reasons:
 *
 *  - `unfinished`: an upload that never completed or failed its check, after a day;
 *  - `finished`: every post that used it is done with it;
 *  - `unused`: no post ever pointed at it, after MEDIA_RETENTION_HOURS.
 *
 * A file a draft, a scheduled post, a running job or a recent failure still needs is none
 * of these, whatever its age. The report and the cleanup ask the same question of the
 * database, so the report cannot promise something else than what is then removed.
 */

import { inArray, sql, type SQL } from 'drizzle-orm';
import { db } from '../db/client.js';
import { mediaAssets } from '../db/schema.js';
import { env } from '../env.js';
import { discardUpload } from '../services/media.js';
import { assetInUse, assetReferenced, releaseAssets } from './asset-retention.js';

const ABANDONED_UPLOAD_HOURS = 24;
/** Files one sweep removes at most, so a backlog cannot stall publishing. */
const SWEEP_BATCH = 50;
/** Files the report names; its totals always cover all of them. */
const REPORT_SAMPLE = 100;

export type CleanupReason = 'unfinished' | 'finished' | 'unused';

/** SQL: why the asset `a` may be removed, or null when it has to stay. */
function cleanupReason(): SQL {
  const id = sql`a.id`;
  return sql`case
    when a.status in ('uploading', 'failed') then
      case when a.created_at < now() - make_interval(hours => ${ABANDONED_UPLOAD_HOURS})
        then 'unfinished' end
    when a.status <> 'ready' or ${assetInUse(id)} then null
    when ${assetReferenced(id)} then 'finished'
    when a.created_at < now() - make_interval(hours => ${env.MEDIA_RETENTION_HOURS}) then 'unused'
  end`;
}

export interface CleanupReport {
  /** False: nothing is removed by itself, and this is what would be. */
  cleanupEnabled: boolean;
  retention: {
    unfinishedUploadHours: number;
    unusedFileHours: number;
    failedPostHours: number;
    filesPerSweep: number;
  };
  removable: Record<CleanupReason, { files: number; bytes: number }>;
  kept: { files: number; bytes: number };
  /** The oldest removable files, by name of nothing the user wrote. */
  sample: {
    assetId: string;
    workspaceId: string;
    storageKey: string;
    reason: CleanupReason;
    sizeBytes: number;
    createdAt: string;
  }[];
}

/** What cleanup would remove right now. Reads the database only and changes nothing. */
export async function cleanupReport(): Promise<CleanupReport> {
  const totals = await db.execute(sql`
    select reason, count(*)::int as files, coalesce(sum(size_bytes), 0)::float8 as bytes
      from (select a.size_bytes, ${cleanupReason()} as reason from media_assets a) assets
     group by reason
  `);
  const sample = await db.execute(sql`
    select * from (
      select a.id, a.workspace_id, a.storage_key, a.size_bytes::float8 as size_bytes, a.created_at,
             ${cleanupReason()} as reason
        from media_assets a
    ) assets
     where reason is not null
     order by created_at
     limit ${REPORT_SAMPLE}
  `);

  const none = () => ({ files: 0, bytes: 0 });
  const report: CleanupReport = {
    cleanupEnabled: env.MEDIA_CLEANUP_ENABLED,
    retention: {
      unfinishedUploadHours: ABANDONED_UPLOAD_HOURS,
      unusedFileHours: env.MEDIA_RETENTION_HOURS,
      failedPostHours: env.MEDIA_FAILED_RETENTION_HOURS,
      filesPerSweep: SWEEP_BATCH,
    },
    removable: { unfinished: none(), finished: none(), unused: none() },
    kept: none(),
    sample: (
      sample.rows as {
        id: string;
        workspace_id: string;
        storage_key: string;
        size_bytes: number;
        created_at: string | Date;
        reason: CleanupReason;
      }[]
    ).map((row) => ({
      assetId: row.id,
      workspaceId: row.workspace_id,
      storageKey: row.storage_key,
      reason: row.reason,
      sizeBytes: row.size_bytes,
      createdAt: new Date(row.created_at).toISOString(),
    })),
  };
  for (const row of totals.rows as { reason: CleanupReason | null; files: number; bytes: number }[]) {
    const { files, bytes } = row;
    if (row.reason) report.removable[row.reason] = { files, bytes };
    else report.kept = { files, bytes };
  }
  return report;
}

/**
 * Removes up to one batch of what the report lists, rows and objects both. Does nothing
 * unless cleanup is enabled. Each file is asked about once more, with its row locked,
 * before it goes.
 */
export async function cleanupAssets(): Promise<number> {
  if (!env.MEDIA_CLEANUP_ENABLED) return 0;
  const result = await db.execute(sql`
    select id, reason from (
      select a.id, a.created_at, ${cleanupReason()} as reason from media_assets a
    ) assets
     where reason is not null
     order by created_at
     limit ${SWEEP_BATCH}
  `);
  const due = result.rows as { id: string; reason: CleanupReason }[];
  const unfinished = due.filter((row) => row.reason === 'unfinished').map((row) => row.id);
  let removed = 0;
  if (unfinished.length > 0) {
    const rows = await db.select().from(mediaAssets).where(inArray(mediaAssets.id, unfinished));
    for (const row of rows) {
      // It may have been completed since the question was asked.
      if (row.status !== 'ready' && (await discardUpload(row))) removed += 1;
    }
  }
  return (
    removed +
    (await releaseAssets(due.filter((row) => row.reason !== 'unfinished').map((row) => row.id)))
  );
}
