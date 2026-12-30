import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { PLAN_KEYS } from '@kinsopa/shared';
import { db } from '../db/client.js';
import { webhookEvents } from '../db/schema.js';
import { allowedOrigins } from '../env.js';
import { conflict, unavailable } from '../lib/errors.js';
import { findSubscription, getEntitlement } from '../services/subscriptions.js';
import { applySubscriptionEvent, subscriptionEventSchema } from '../billing/events.js';
import {
  createCheckout,
  createPortalSession,
  missingBillingSettings,
  productId,
  verifyPolarSignature,
} from '../billing/polar.js';
import { eq } from 'drizzle-orm';

const checkoutSchema = z.object({ plan: z.enum(PLAN_KEYS), interval: z.enum(['month', 'year']) });

const webOrigin = () => allowedOrigins[0] ?? 'http://localhost:3000';

/** Users see a plain sentence; the reason goes to the log for an admin. */
function notOpen(request: FastifyRequest, detail: object) {
  request.log.error(detail, 'checkout unavailable');
  return unavailable('Checkout isn’t open yet. Please try again soon.');
}

export const billingRoutes: FastifyPluginAsync = async (app) => {
  app.post('/v1/billing/checkout', async (request) => {
    const user = await request.server.requireUser(request);
    const { plan, interval } = checkoutSchema.parse(request.body ?? {});
    const { active, complimentary, manageable } = await getEntitlement(user.id);
    if ((active && !complimentary) || manageable) {
      throw conflict('You already have a subscription. Manage it from Billing.');
    }

    const missing = missingBillingSettings();
    const product = productId(plan, interval);
    if (missing.length > 0 || !product) throw notOpen(request, { missing });

    try {
      const url = await createCheckout({
        productId: product,
        userId: user.id,
        email: user.email,
        successUrl: `${webOrigin()}/billing/return`,
      });
      return { url };
    } catch (error) {
      throw notOpen(request, { error: (error as Error).message });
    }
  });

  app.post('/v1/billing/portal', async (request) => {
    const user = await request.server.requireUser(request);
    if (!(await findSubscription(user.id))) throw conflict('There is no subscription to manage yet.');
    try {
      return { url: await createPortalSession(user.id, `${webOrigin()}/app/settings/billing`) };
    } catch (error) {
      request.log.error({ error: (error as Error).message }, 'customer portal unavailable');
      throw unavailable('Billing is unavailable right now. Please try again shortly.');
    }
  });

  await app.register(async (scope) => {
    // Signatures cover the exact bytes, so this route reads the raw body itself.
    scope.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_request, body, done) => {
      done(null, body);
    });

    scope.post('/v1/webhooks/polar', async (request, reply) => {
      const rawBody = request.body as Buffer;
      const headers = {
        'webhook-id': String(request.headers['webhook-id'] ?? ''),
        'webhook-timestamp': String(request.headers['webhook-timestamp'] ?? ''),
        'webhook-signature': String(request.headers['webhook-signature'] ?? ''),
      };
      if (!verifyPolarSignature(rawBody, headers)) {
        request.log.warn('rejected Polar webhook with an invalid signature');
        return reply.code(403).send({ error: { code: 'forbidden', message: 'Invalid signature.' } });
      }

      const eventId = headers['webhook-id'];
      const seen = await db
        .select({ id: webhookEvents.id })
        .from(webhookEvents)
        .where(eq(webhookEvents.eventId, eventId))
        .limit(1);
      if (seen.length > 0) return reply.code(202).send({ received: true, duplicate: true });

      const event = subscriptionEventSchema.safeParse(JSON.parse(rawBody.toString('utf8')));
      if (event.success) await applySubscriptionEvent(event.data, request.log);

      // Recorded only after it was applied, so a failed delivery is retried.
      await db
        .insert(webhookEvents)
        .values({ provider: 'polar', eventId, processedAt: new Date() })
        .onConflictDoNothing();
      return reply.code(202).send({ received: true });
    });
  });
};
