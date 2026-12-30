import { and, desc, eq, isNull } from 'drizzle-orm';
import type { PlanKey, Role } from '@kinsopa/shared';
import { db } from '../db/client.js';
import { invitations, memberships, users, workspaces } from '../db/schema.js';
import { conflict, forbidden, notFound } from '../lib/errors.js';
import { randomToken } from '../lib/crypto.js';
import { assertCanAddMember } from './limits.js';
import { findMember } from './members.js';
import { requireSubscription } from './subscriptions.js';

const INVITE_TTL_DAYS = 7;

export interface InvitationRecord {
  id: string;
  email: string;
  role: Role;
  createdAt: Date;
  expiresAt: Date;
  acceptedAt: Date | null;
}

export async function listInvitations(workspaceId: string): Promise<InvitationRecord[]> {
  return db
    .select({
      id: invitations.id,
      email: invitations.email,
      role: invitations.role,
      createdAt: invitations.createdAt,
      expiresAt: invitations.expiresAt,
      acceptedAt: invitations.acceptedAt,
    })
    .from(invitations)
    .where(and(eq(invitations.workspaceId, workspaceId), isNull(invitations.acceptedAt)))
    .orderBy(desc(invitations.createdAt));
}

export async function createInvitation(input: {
  workspaceId: string;
  planKey: PlanKey;
  actorUserId: string;
  email: string;
  role: Role;
  webOrigin: string;
}): Promise<InvitationRecord & { inviteUrl: string }> {
  const email = input.email.trim().toLowerCase();

  const existingMember = await db
    .select({ userId: users.id })
    .from(users)
    .innerJoin(memberships, eq(memberships.userId, users.id))
    .where(and(eq(memberships.workspaceId, input.workspaceId), eq(users.email, email)))
    .limit(1);
  if (existingMember.length > 0) {
    throw conflict('That person is already a member of this workspace.');
  }

  await assertCanAddMember(input.workspaceId, input.planKey);

  const token = randomToken(24);
  const expiresAt = new Date(Date.now() + INVITE_TTL_DAYS * 24 * 60 * 60 * 1000);

  const inserted = await db
    .insert(invitations)
    .values({
      workspaceId: input.workspaceId,
      email,
      role: input.role,
      token,
      invitedByUserId: input.actorUserId,
      expiresAt,
    })
    .returning();

  const row = inserted[0];
  if (!row) throw new Error('Failed to create the invitation.');

  return {
    id: row.id,
    email: row.email,
    role: row.role,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    acceptedAt: row.acceptedAt,
    inviteUrl: `${input.webOrigin}/invite/${token}`,
  };
}

export async function revokeInvitation(workspaceId: string, invitationId: string): Promise<void> {
  const deleted = await db
    .delete(invitations)
    .where(and(eq(invitations.workspaceId, workspaceId), eq(invitations.id, invitationId)))
    .returning({ id: invitations.id });
  if (deleted.length === 0) throw notFound('Invitation not found.');
}

export async function acceptInvitation(input: {
  token: string;
  userId: string;
  userEmail: string;
}): Promise<{ workspaceId: string }> {
  const rows = await db
    .select()
    .from(invitations)
    .where(eq(invitations.token, input.token))
    .limit(1);
  const invitation = rows[0];
  if (!invitation) throw notFound('This invitation link is not valid.');
  if (invitation.acceptedAt) throw conflict('This invitation was already accepted.');
  if (invitation.expiresAt.getTime() < Date.now()) {
    throw forbidden('This invitation has expired. Ask for a new one.');
  }
  if (invitation.email.toLowerCase() !== input.userEmail.toLowerCase()) {
    throw forbidden('This invitation was sent to a different email address.');
  }

  const [workspace] = await db
    .select({ ownerUserId: workspaces.ownerUserId })
    .from(workspaces)
    .where(eq(workspaces.id, invitation.workspaceId));
  await requireSubscription(workspace!.ownerUserId);

  const alreadyMember = await findMember(invitation.workspaceId, input.userId);
  if (alreadyMember) {
    throw conflict('You are already a member of this workspace.');
  }

  await db.transaction(async (tx) => {
    await tx.insert(memberships).values({
      workspaceId: invitation.workspaceId,
      userId: input.userId,
      role: invitation.role,
    });
    await tx
      .update(invitations)
      .set({ acceptedAt: new Date() })
      .where(eq(invitations.id, invitation.id));
  });

  return { workspaceId: invitation.workspaceId };
}

export async function findInvitationByToken(token: string) {
  const rows = await db
    .select({
      id: invitations.id,
      workspaceId: invitations.workspaceId,
      workspaceName: workspaces.name,
      email: invitations.email,
      role: invitations.role,
      expiresAt: invitations.expiresAt,
      acceptedAt: invitations.acceptedAt,
    })
    .from(invitations)
    .innerJoin(workspaces, eq(workspaces.id, invitations.workspaceId))
    .where(eq(invitations.token, token))
    .limit(1);
  return rows[0];
}
