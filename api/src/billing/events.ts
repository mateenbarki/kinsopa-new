/** Applies a verified `subscription.*` event. This is the only thing that grants paid access. */
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { FastifyBaseLogger } from 'fastify';
import { db } from '../db/client.js';
import { subscriptions, users } from '../db/schema.js';
import { findSubscription } from '../services/subscriptions.js';
import { planForProduct } from './polar.js';

export const subscriptionEventSchema = z.object({
  type: z.string().startsWith('subscription.'),
  data: z.object({
    id: z.string(),
    status: z.string(),
    product_id: z.string(),
    customer_id: z.string(),
    customer: z.object({ external_id: z.string().nullish() }),
    created_at: z.string(),
    modified_at: z.string().nullish(),
    current_period_end: z.string().nullish(),
    cancel_at_period_end: z.boolean().default(false),
  }),
});

type Status = (typeof subscriptions.$inferSelect)['status'];

function toStatus(type: string, status: string): Status {
  if (type === 'subscription.revoked') return 'canceled';
  if (status === 'active' || status === 'trialing' || status === 'past_due' || status === 'incomplete') {
    return status;
  }
  return 'canceled';
}

export async function applySubscriptionEvent(
  event: z.infer<typeof subscriptionEventSchema>,
  log: FastifyBaseLogger,
): Promise<void> {
  const { data } = event;
  const userId = z.uuid().safeParse(data.customer.external_id);
  const planKey = planForProduct(data.product_id);
  if (!userId.success || !planKey) {
    log.error({ subscription: data.id }, 'Polar event has an unknown customer or product');
    return;
  }
  const [user] = await db.select({ id: users.id }).from(users).where(eq(users.id, userId.data)).limit(1);
  if (!user) return;

  const status = toStatus(event.type, data.status);
  const modifiedAt = new Date(data.modified_at ?? data.created_at);
  const current = await findSubscription(user.id);

  if (current) {
    const sameSubscription = current.providerSubscriptionId === data.id;
    // A late delivery must not overwrite newer state.
    if (sameSubscription && current.providerModifiedAt && modifiedAt < current.providerModifiedAt) return;
    // An old subscription ending must not remove access given by its replacement.
    if (!sameSubscription && current.status === 'active' && status !== 'active') return;
  }

  const values = {
    planKey,
    status,
    providerCustomerId: data.customer_id,
    providerSubscriptionId: data.id,
    providerModifiedAt: modifiedAt,
    currentPeriodEnd: data.current_period_end ? new Date(data.current_period_end) : null,
    cancelAtPeriodEnd: data.cancel_at_period_end,
    updatedAt: new Date(),
  };
  await db
    .insert(subscriptions)
    .values({ userId: user.id, ...values })
    .onConflictDoUpdate({ target: subscriptions.userId, set: values });
}
