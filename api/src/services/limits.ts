import { and, count, countDistinct, eq, gte, inArray, isNull, sql } from 'drizzle-orm';
import { PLAN_DEFINITIONS, type PlanKey } from '@kinsopa/shared';
import { db } from '../db/client.js';
import { memberships, plans, socialAccounts, usageRecords, workspaces } from '../db/schema.js';
import { forbidden } from '../lib/errors.js';

export interface EffectivePlan {
  key: string;
  name: string;
  priceMonthlyCents: number;
  features: string[];
  workspaceLimit: number;
  userLimit: number;
  accountLimit: number;
}

export async function getPlan(key: PlanKey): Promise<EffectivePlan> {
  const [row] = await db.select().from(plans).where(eq(plans.key, key)).limit(1);
  return row ?? PLAN_DEFINITIONS.find((plan) => plan.key === key)!;
}

export async function listPlans(): Promise<EffectivePlan[]> {
  const rows = await db.select().from(plans).orderBy(plans.sort);
  return rows.length > 0 ? rows : PLAN_DEFINITIONS;
}

export async function countOwnedWorkspaces(userId: string): Promise<number> {
  const rows = await db
    .select({ value: count() })
    .from(workspaces)
    .where(and(eq(workspaces.ownerUserId, userId), isNull(workspaces.deletedAt)));
  return Number(rows[0]?.value ?? 0);
}

export interface WorkspaceUsage {
  publishesThisMonth: number;
  accounts: number;
  members: number;
}

export function startOfMonth(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

/** Workspaces belonging to the same subscriber as this one. */
function siblingWorkspaceIds(workspaceId: string) {
  const owner = db
    .select({ id: workspaces.ownerUserId })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId));
  return db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(and(inArray(workspaces.ownerUserId, owner), isNull(workspaces.deletedAt)));
}

/** Accounts and members count across the subscriber's workspaces; posts per workspace. */
export async function workspaceUsage(workspaceId: string): Promise<WorkspaceUsage> {
  const [accountRows, memberRows, publishRows] = await Promise.all([
    db
      .select({ value: count() })
      .from(socialAccounts)
      .where(
        and(
          inArray(socialAccounts.workspaceId, siblingWorkspaceIds(workspaceId)),
          sql`${socialAccounts.status} <> 'disconnected'`,
        ),
      ),
    db
      .select({ value: countDistinct(memberships.userId) })
      .from(memberships)
      .where(inArray(memberships.workspaceId, siblingWorkspaceIds(workspaceId))),
    db
      .select({ value: count() })
      .from(usageRecords)
      .where(
        and(
          eq(usageRecords.workspaceId, workspaceId),
          eq(usageRecords.kind, 'publish'),
          gte(usageRecords.createdAt, startOfMonth()),
        ),
      ),
  ]);

  return {
    accounts: Number(accountRows[0]?.value ?? 0),
    members: Number(memberRows[0]?.value ?? 0),
    publishesThisMonth: Number(publishRows[0]?.value ?? 0),
  };
}

export async function assertCanAddAccount(workspaceId: string, planKey: PlanKey): Promise<void> {
  const plan = await getPlan(planKey);
  const usage = await workspaceUsage(workspaceId);
  if (usage.accounts >= plan.accountLimit) {
    throw forbidden(
      `The ${plan.name} plan allows ${plan.accountLimit} connected accounts. Disconnect one or upgrade to add another.`,
    );
  }
}

export async function assertCanAddMember(workspaceId: string, planKey: PlanKey): Promise<void> {
  const plan = await getPlan(planKey);
  const usage = await workspaceUsage(workspaceId);
  if (usage.members >= plan.userLimit) {
    throw forbidden(
      `The ${plan.name} plan allows ${plan.userLimit} team ${plan.userLimit === 1 ? 'member' : 'members'}.`,
    );
  }
}
