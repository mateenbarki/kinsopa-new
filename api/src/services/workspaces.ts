import { and, desc, eq, isNull } from 'drizzle-orm';
import type { Role, WorkspaceSummaryDTO } from '@kinsopa/shared';
import { db } from '../db/client.js';
import { memberships, workspaces, type WorkspaceRow } from '../db/schema.js';
import { forbidden, notFound } from '../lib/errors.js';
import { randomToken } from '../lib/crypto.js';
import { queueWorkspaceObjects } from '../publish/media-lifecycle.js';
import { countOwnedWorkspaces, getPlan } from './limits.js';
import { getEntitlement, requireSubscription } from './subscriptions.js';

export interface WorkspaceAccess {
  workspace: WorkspaceRow;
  role: Role;
}

function slugify(name: string): string {
  const base = name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return base.length >= 2 ? base : 'workspace';
}

async function uniqueSlug(name: string): Promise<string> {
  const base = slugify(name);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const candidate = attempt === 0 ? base : `${base}-${randomToken(3).toLowerCase()}`;
    const existing = await db
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(eq(workspaces.slug, candidate))
      .limit(1);
    if (existing.length === 0) return candidate;
  }
  return `${base}-${randomToken(4).toLowerCase()}`;
}

export async function listWorkspacesForUser(userId: string) {
  const rows = await db
    .select({
      id: workspaces.id,
      name: workspaces.name,
      slug: workspaces.slug,
      ownerUserId: workspaces.ownerUserId,
      createdAt: workspaces.createdAt,
      role: memberships.role,
    })
    .from(memberships)
    .innerJoin(workspaces, eq(workspaces.id, memberships.workspaceId))
    .where(
      and(eq(memberships.userId, userId), isNull(workspaces.deletedAt)),
    )
    .orderBy(desc(workspaces.createdAt));
  return rows;
}

export async function createWorkspace(input: {
  userId: string;
  name: string;
  ip?: string;
}): Promise<WorkspaceRow> {
  const plan = await getPlan(await requireSubscription(input.userId));
  const limit = plan.workspaceLimit;
  const used = await countOwnedWorkspaces(input.userId);
  if (used >= limit) {
    throw forbidden(
      limit === 1
        ? 'Your plan includes 1 workspace. Upgrade to create another.'
        : `Your plan includes ${limit} workspaces. Upgrade to create another.`,
    );
  }

  const slug = await uniqueSlug(input.name);

  const workspace = await db.transaction(async (tx) => {
    const inserted = await tx
      .insert(workspaces)
      .values({ name: input.name, slug, ownerUserId: input.userId })
      .returning();
    const row = inserted[0];
    if (!row) throw new Error('Failed to create the workspace.');

    await tx.insert(memberships).values({
      workspaceId: row.id,
      userId: input.userId,
      role: 'owner',
    });

    return row;
  });

  return workspace;
}

/** Adds the owner's plan to each workspace, as the web app needs it. */
export async function toSummaries(
  rows: { id: string; name: string; slug: string; role: Role; ownerUserId: string; createdAt: Date }[],
): Promise<WorkspaceSummaryDTO[]> {
  return Promise.all(
    rows.map(async (row) => {
      const { active, planKey } = await getEntitlement(row.ownerUserId);
      return {
        id: row.id,
        name: row.name,
        slug: row.slug,
        role: row.role,
        planKey,
        active,
        createdAt: row.createdAt.toISOString(),
      };
    }),
  );
}

/** Every workspace-scoped request goes through this. Non-members get a 404. */
export async function requireMembership(
  userId: string,
  workspaceId: string,
): Promise<WorkspaceAccess> {
  const rows = await db
    .select({ workspace: workspaces, role: memberships.role })
    .from(workspaces)
    .innerJoin(memberships, eq(memberships.workspaceId, workspaces.id))
    .where(
      and(
        eq(workspaces.id, workspaceId),
        eq(memberships.userId, userId),
        isNull(workspaces.deletedAt),
      ),
    )
    .limit(1);

  const row = rows[0];
  if (!row) throw notFound('Workspace not found.');
  return { workspace: row.workspace, role: row.role };
}

export async function renameWorkspace(workspaceId: string, name: string): Promise<WorkspaceRow> {
  const updated = await db
    .update(workspaces)
    .set({ name, updatedAt: new Date() })
    .where(eq(workspaces.id, workspaceId))
    .returning();
  const row = updated[0];
  if (!row) throw notFound('Workspace not found.');
  return row;
}

/**
 * Hard delete: cascades to memberships, posts, accounts and tokens. Stored files are
 * queued for deletion first; the media sweep removes them.
 */
export async function deleteWorkspace(workspaceId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await queueWorkspaceObjects(tx, [workspaceId]);
    await tx.delete(workspaces).where(eq(workspaces.id, workspaceId));
  });
}
