import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { SocialAccountDTO } from '@kinsopa/shared';
import { db } from '../db/client.js';
import { accountGroupMembers, accountGroups, socialAccounts } from '../db/schema.js';
import { notFound } from '../lib/errors.js';

/** Never selects social_credentials: no token material leaves this module. */
export async function listConnections(workspaceId: string): Promise<SocialAccountDTO[]> {
  const rows = await db
    .select({
      id: socialAccounts.id,
      platform: socialAccounts.platform,
      displayName: socialAccounts.displayName,
      externalId: socialAccounts.externalId,
      avatarUrl: socialAccounts.avatarUrl,
      status: socialAccounts.status,
      tokenExpiresAt: socialAccounts.tokenExpiresAt,
      lastCheckedAt: socialAccounts.lastCheckedAt,
      createdAt: socialAccounts.createdAt,
    })
    .from(socialAccounts)
    .where(and(eq(socialAccounts.workspaceId, workspaceId), sql`${socialAccounts.status} <> 'disconnected'`))
    .orderBy(asc(socialAccounts.platform), asc(socialAccounts.displayName));

  return rows.map((row) => ({
    id: row.id,
    platform: row.platform,
    displayName: row.displayName,
    externalId: row.externalId,
    avatarUrl: row.avatarUrl,
    status: row.status,
    tokenExpiresAt: row.tokenExpiresAt?.toISOString() ?? null,
    lastCheckedAt: row.lastCheckedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  }));
}

/**
 * Removes the account and, by cascade, its encrypted credentials. Provider-side
 * revocation is performed by the platform adapter that created the account
 * (phase 3); nothing is published from a deleted account because its rows are gone.
 */
export async function disconnectAccount(workspaceId: string, accountId: string): Promise<void> {
  const deleted = await db
    .delete(socialAccounts)
    .where(and(eq(socialAccounts.workspaceId, workspaceId), eq(socialAccounts.id, accountId)))
    .returning({ id: socialAccounts.id });
  if (deleted.length === 0) throw notFound('Account not found.');
}

export async function countConnections(workspaceId: string): Promise<number> {
  const rows = await db
    .select({ value: sql<number>`count(*)::int` })
    .from(socialAccounts)
    .where(
      and(eq(socialAccounts.workspaceId, workspaceId), sql`${socialAccounts.status} <> 'disconnected'`),
    );
  return Number(rows[0]?.value ?? 0);
}

export interface AccountGroupRecord {
  id: string;
  name: string;
  accountIds: string[];
}

export async function listAccountGroups(workspaceId: string): Promise<AccountGroupRecord[]> {
  const groups = await db
    .select({ id: accountGroups.id, name: accountGroups.name })
    .from(accountGroups)
    .where(eq(accountGroups.workspaceId, workspaceId))
    .orderBy(asc(accountGroups.createdAt));

  if (groups.length === 0) return [];

  const members = await db
    .select({
      groupId: accountGroupMembers.groupId,
      accountId: accountGroupMembers.socialAccountId,
    })
    .from(accountGroupMembers)
    .innerJoin(socialAccounts, eq(socialAccounts.id, accountGroupMembers.socialAccountId))
    .where(
      and(
        eq(socialAccounts.workspaceId, workspaceId),
        inArray(
          accountGroupMembers.groupId,
          groups.map((group) => group.id),
        ),
      ),
    );

  return groups.map((group) => ({
    id: group.id,
    name: group.name,
    accountIds: members
      .filter((member) => member.groupId === group.id)
      .map((member) => member.accountId),
  }));
}

export async function createAccountGroup(input: {
  workspaceId: string;
  userId: string;
  name: string;
  accountIds: string[];
}): Promise<AccountGroupRecord> {
  const group = await db.transaction(async (tx) => {
    const inserted = await tx
      .insert(accountGroups)
      .values({
        workspaceId: input.workspaceId,
        name: input.name,
        createdByUserId: input.userId,
      })
      .returning();
    const row = inserted[0];
    if (!row) throw new Error('Failed to create the group.');

    if (input.accountIds.length > 0) {
      const owned = await tx
        .select({ id: socialAccounts.id })
        .from(socialAccounts)
        .where(
          and(
            eq(socialAccounts.workspaceId, input.workspaceId),
            inArray(socialAccounts.id, input.accountIds),
          ),
        );
      if (owned.length !== new Set(input.accountIds).size) {
        throw notFound('One of the accounts is not in this workspace.');
      }
      await tx.insert(accountGroupMembers).values(
        input.accountIds.map((accountId) => ({
          groupId: row.id,
          socialAccountId: accountId,
        })),
      );
    }

    return row;
  });

  return { id: group.id, name: group.name, accountIds: input.accountIds };
}

export async function deleteAccountGroup(workspaceId: string, groupId: string): Promise<void> {
  const deleted = await db
    .delete(accountGroups)
    .where(and(eq(accountGroups.workspaceId, workspaceId), eq(accountGroups.id, groupId)))
    .returning({ id: accountGroups.id });
  if (deleted.length === 0) throw notFound('Group not found.');
}
