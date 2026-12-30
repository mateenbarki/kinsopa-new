import { and, count, eq, gte, isNull, sql } from 'drizzle-orm';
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
  publishesPerMonth: number | null;
}

const FALLBACK_PLAN: EffectivePlan = {
  key: 'free',
  name: 'Free',
  priceMonthlyCents: 0,
  features: PLAN_DEFINITIONS[0]!.features,
  workspaceLimit: 1,
  userLimit: 1,
  accountLimit: 3,
  publishesPerMonth: 10,
};

export async function getPlan(key: string): Promise<EffectivePlan> {
  const rows = await db.select().from(plans).where(eq(plans.key, key)).limit(1);
  const row = rows[0];
  if (!row) {
    const definition = PLAN_DEFINITIONS.find((plan) => plan.key === key);
    if (!definition) return FALLBACK_PLAN;
    return {
      key: definition.key,
      name: definition.name,
      priceMonthlyCents: definition.priceMonthlyCents,
      features: definition.features,
      workspaceLimit: definition.workspaceLimit,
      userLimit: definition.userLimit,
      accountLimit: definition.accountLimit,
      publishesPerMonth: definition.publishesPerMonth,
    };
  }
  return {
    key: row.key,
    name: row.name,
    priceMonthlyCents: row.priceMonthlyCents,
    features: row.features,
    workspaceLimit: row.workspaceLimit,
    userLimit: row.userLimit,
    accountLimit: row.accountLimit,
    publishesPerMonth: row.publishesPerMonth,
  };
}

export async function listPlans(): Promise<EffectivePlan[]> {
  const rows = await db.select().from(plans).orderBy(plans.sort);
  if (rows.length === 0) return PLAN_DEFINITIONS.map((plan) => ({ ...plan }));
  return rows.map((row) => ({
    key: row.key,
    name: row.name,
    priceMonthlyCents: row.priceMonthlyCents,
    features: row.features,
    workspaceLimit: row.workspaceLimit,
    userLimit: row.userLimit,
    accountLimit: row.accountLimit,
    publishesPerMonth: row.publishesPerMonth,
  }));
}

/** The best plan across the workspaces a user owns sets how many they may create. */
export async function workspaceLimitForUser(userId: string): Promise<number> {
  const rows = await db
    .select({ planKey: workspaces.planKey })
    .from(workspaces)
    .where(and(eq(workspaces.ownerUserId, userId), isNull(workspaces.deletedAt)));

  if (rows.length === 0) return FALLBACK_PLAN.workspaceLimit;

  let limit = 0;
  for (const row of rows) {
    const plan = await getPlan(row.planKey);
    limit = Math.max(limit, plan.workspaceLimit);
  }
  return limit || FALLBACK_PLAN.workspaceLimit;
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

export async function workspaceUsage(workspaceId: string): Promise<WorkspaceUsage> {
  const [accountRows, memberRows, publishRows] = await Promise.all([
    db
      .select({ value: count() })
      .from(socialAccounts)
      .where(
        and(
          eq(socialAccounts.workspaceId, workspaceId),
          sql`${socialAccounts.status} <> 'disconnected'`,
        ),
      ),
    db.select({ value: count() }).from(memberships).where(eq(memberships.workspaceId, workspaceId)),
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

export async function assertCanAddAccount(workspaceId: string, planKey: string): Promise<void> {
  const plan = await getPlan(planKey);
  const usage = await workspaceUsage(workspaceId);
  if (usage.accounts >= plan.accountLimit) {
    throw forbidden(
      `The ${plan.name} plan allows ${plan.accountLimit} connected accounts. Disconnect one or upgrade to add another.`,
    );
  }
}

export async function assertCanAddMember(workspaceId: string, planKey: string): Promise<void> {
  const plan = await getPlan(planKey);
  const usage = await workspaceUsage(workspaceId);
  if (usage.members >= plan.userLimit) {
    throw forbidden(
      `The ${plan.name} plan allows ${plan.userLimit} ${plan.userLimit === 1 ? 'member' : 'members'} per workspace.`,
    );
  }
}

export async function assertCanPublish(workspaceId: string, planKey: string): Promise<void> {
  const plan = await getPlan(planKey);
  if (plan.publishesPerMonth == null) return;
  const usage = await workspaceUsage(workspaceId);
  if (usage.publishesThisMonth >= plan.publishesPerMonth) {
    throw forbidden(
      `The ${plan.name} plan includes ${plan.publishesPerMonth} publishes per month. Upgrade to keep publishing.`,
    );
  }
}

export function isPlanKey(value: string): value is PlanKey {
  return PLAN_DEFINITIONS.some((plan) => plan.key === value);
}
