import type { FastifyPluginAsync } from 'fastify';
import { eq } from 'drizzle-orm';
import { Webhook } from 'svix';
import { env, webhookConfigured } from '../env.js';
import { db } from '../db/client.js';
import { webhookEvents } from '../db/schema.js';
import { markUserDeleted, upsertUserFromClerk } from '../services/users.js';

interface ClerkWebhookPayload {
  type?: string;
  data?: {
    id?: string;
    first_name?: string | null;
    last_name?: string | null;
    username?: string | null;
    image_url?: string | null;
    primary_email_address_id?: string | null;
    email_addresses?: { id: string; email_address: string }[];
  };
}

function profileFromPayload(data: NonNullable<ClerkWebhookPayload['data']>) {
  const primary =
    data.email_addresses?.find((address) => address.id === data.primary_email_address_id) ??
    data.email_addresses?.[0];
  return {
    email: primary?.email_address ?? '',
    name: [data.first_name, data.last_name].filter(Boolean).join(' ') || data.username || null,
    imageUrl: data.image_url ?? null,
  };
}

export const webhookRoutes: FastifyPluginAsync = async (app) => {
  await app.register(async (scope) => {
    // Clerk signs the exact bytes, so this route reads the raw body itself.
    scope.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_request, body, done) => {
      done(null, body);
    });

    scope.post('/v1/webhooks/clerk', async (request, reply) => {
      if (!webhookConfigured) {
        return reply.code(503).send({
          error: {
            code: 'unavailable',
            message: 'Clerk webhooks are not configured on this deployment.',
          },
        });
      }

      const svixId = request.headers['svix-id'];
      const svixTimestamp = request.headers['svix-timestamp'];
      const svixSignature = request.headers['svix-signature'];

      if (
        typeof svixId !== 'string' ||
        typeof svixTimestamp !== 'string' ||
        typeof svixSignature !== 'string'
      ) {
        return reply.code(400).send({
          error: { code: 'bad_request', message: 'Missing webhook signature headers.' },
        });
      }

      const rawBody = Buffer.isBuffer(request.body) ? request.body : Buffer.from('');
      let payload: ClerkWebhookPayload;

      try {
        const verifier = new Webhook(env.CLERK_WEBHOOK_SECRET as string);
        payload = verifier.verify(rawBody.toString('utf8'), {
          'svix-id': svixId,
          'svix-timestamp': svixTimestamp,
          'svix-signature': svixSignature,
        }) as ClerkWebhookPayload;
      } catch {
        request.log.warn('rejected Clerk webhook with an invalid signature');
        return reply.code(400).send({
          error: { code: 'bad_request', message: 'Invalid webhook signature.' },
        });
      }

      // Idempotency: the provider's event id is unique, so a retry is a no-op.
      const recorded = await db
        .insert(webhookEvents)
        .values({ provider: 'clerk', eventId: svixId })
        .onConflictDoNothing()
        .returning({ id: webhookEvents.id });

      if (recorded.length === 0) {
        return reply.code(200).send({ received: true, duplicate: true });
      }

      const data = payload.data;
      const clerkId = data?.id;

      if (clerkId) {
        if (payload.type === 'user.created' || payload.type === 'user.updated') {
          const profile = profileFromPayload(data);
          if (profile.email) {
            await upsertUserFromClerk({ clerkId, ...profile });
          }
        } else if (payload.type === 'user.deleted') {
          await markUserDeleted(clerkId);
        }
      }

      await db
        .update(webhookEvents)
        .set({ processedAt: new Date() })
        .where(eq(webhookEvents.eventId, svixId));

      return reply.code(200).send({ received: true });
    });
  });
};
