import { db } from '../db/client.js';
import { auditLogs } from '../db/schema.js';

/**
 * Audit rows are best-effort: a failed audit write must never fail the request
 * that it describes, and metadata is only ever ids and short enum-ish strings.
 */
export async function recordAudit(input: {
  workspaceId?: string | null;
  actorUserId?: string | null;
  action: string;
  targetType?: string | null;
  targetId?: string | null;
  metadata?: Record<string, unknown>;
  ip?: string | null;
}): Promise<void> {
  try {
    await db.insert(auditLogs).values({
      workspaceId: input.workspaceId ?? null,
      actorUserId: input.actorUserId ?? null,
      action: input.action,
      targetType: input.targetType ?? null,
      targetId: input.targetId ?? null,
      metadata: input.metadata ?? {},
      ip: input.ip ?? null,
    });
  } catch (error) {
    console.error(
      '[audit] failed to record',
      input.action,
      error instanceof Error ? error.message : 'unknown error',
    );
  }
}
