import { and, asc, eq } from 'drizzle-orm';
import { canAssignRole, roleRank, type Role } from '@kinsopa/shared';
import { db } from '../db/client.js';
import { memberships, users } from '../db/schema.js';
import { conflict, forbidden, notFound } from '../lib/errors.js';

export interface MemberRecord {
  userId: string;
  role: Role;
  name: string | null;
  email: string;
  imageUrl: string | null;
  joinedAt: Date;
}

export async function listMembers(workspaceId: string): Promise<MemberRecord[]> {
  return db
    .select({
      userId: users.id,
      role: memberships.role,
      name: users.name,
      email: users.email,
      imageUrl: users.imageUrl,
      joinedAt: memberships.createdAt,
    })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(eq(memberships.workspaceId, workspaceId))
    .orderBy(asc(memberships.createdAt));
}

export async function findMember(workspaceId: string, userId: string) {
  const rows = await db
    .select()
    .from(memberships)
    .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, userId)))
    .limit(1);
  return rows[0];
}

export async function updateMemberRole(input: {
  workspaceId: string;
  actorRole: Role;
  actorUserId: string;
  targetUserId: string;
  role: Role;
}): Promise<void> {
  const target = await findMember(input.workspaceId, input.targetUserId);
  if (!target) throw notFound('Member not found.');
  if (target.role === 'owner') throw forbidden('The workspace owner’s role cannot be changed.');
  if (input.targetUserId === input.actorUserId) {
    throw forbidden('You cannot change your own role.');
  }
  if (!canAssignRole(input.actorRole, input.role)) {
    throw forbidden('You cannot assign that role.');
  }
  if (roleRank(input.actorRole) <= roleRank(target.role)) {
    throw forbidden('You cannot change the role of someone at or above your own level.');
  }

  await db
    .update(memberships)
    .set({ role: input.role, updatedAt: new Date() })
    .where(
      and(eq(memberships.workspaceId, input.workspaceId), eq(memberships.userId, input.targetUserId)),
    );
}

export async function removeMember(input: {
  workspaceId: string;
  actorRole: Role;
  actorUserId: string;
  targetUserId: string;
}): Promise<void> {
  const target = await findMember(input.workspaceId, input.targetUserId);
  if (!target) throw notFound('Member not found.');
  if (target.role === 'owner') throw forbidden('The workspace owner cannot be removed.');
  if (input.targetUserId === input.actorUserId) {
    throw conflict('Leave the workspace from Settings instead of removing yourself.');
  }
  if (roleRank(input.actorRole) <= roleRank(target.role)) {
    throw forbidden('You cannot remove someone at or above your own level.');
  }

  await db
    .delete(memberships)
    .where(
      and(eq(memberships.workspaceId, input.workspaceId), eq(memberships.userId, input.targetUserId)),
    );
}

/** A member may leave a workspace they do not own. */
export async function leaveWorkspace(workspaceId: string, userId: string): Promise<void> {
  const member = await findMember(workspaceId, userId);
  if (!member) throw notFound('You are not a member of this workspace.');
  if (member.role === 'owner') {
    throw forbidden('Transfer ownership or delete the workspace instead of leaving it.');
  }
  await db
    .delete(memberships)
    .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, userId)));
}
