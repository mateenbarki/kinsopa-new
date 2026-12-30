/**
 * Who has access. A subscription belongs to a user and unlocks every workspace
 * they own. Lapsing removes access only: nothing is disconnected or deleted.
 */
import { eq } from 'drizzle-orm';
import { isPlanKey, type PlanKey, type SubscriptionDTO } from '@kinsopa/shared';
import { db } from '../db/client.js';
import { subscriptions, users } from '../db/schema.js';
import { paymentRequired } from '../lib/errors.js';

export interface Entitlement extends Omit<SubscriptionDTO, 'planKey' | 'currentPeriodEnd'> {
  planKey: PlanKey | null;
  currentPeriodEnd: Date | null;
}

export async function findSubscription(userId: string) {
  const rows = await db.select().from(subscriptions).where(eq(subscriptions.userId, userId)).limit(1);
  return rows[0];
}

export async function getEntitlement(userId: string): Promise<Entitlement> {
  const [user] = await db
    .select({ complimentary: users.complimentaryAccess })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  const row = await findSubscription(userId);
  const complimentary = user?.complimentary ?? false;
  const paid = row?.status === 'active' || row?.status === 'trialing';
  const paidPlan = paid && isPlanKey(row.planKey) ? row.planKey : null;

  return {
    active: complimentary || paidPlan !== null,
    // Complimentary accounts get the larger plan so reviewers can try everything.
    planKey: complimentary ? 'agency' : paidPlan,
    complimentary,
    status: row?.status ?? null,
    currentPeriodEnd: row?.currentPeriodEnd ?? null,
    cancelAtPeriodEnd: row?.cancelAtPeriodEnd ?? false,
    manageable: Boolean(row && row.status !== 'canceled'),
  };
}

export function toSubscriptionDTO(entitlement: Entitlement): SubscriptionDTO {
  return { ...entitlement, currentPeriodEnd: entitlement.currentPeriodEnd?.toISOString() ?? null };
}

/** Throws 402 unless the given subscriber (usually a workspace owner) has access. */
export async function requireSubscription(userId: string): Promise<PlanKey> {
  const { planKey } = await getEntitlement(userId);
  if (!planKey) throw paymentRequired();
  return planKey;
}

export async function setComplimentaryAccess(email: string, granted: boolean): Promise<number> {
  const updated = await db
    .update(users)
    .set({ complimentaryAccess: granted, updatedAt: new Date() })
    .where(eq(users.email, email))
    .returning({ id: users.id });
  return updated.length;
}
