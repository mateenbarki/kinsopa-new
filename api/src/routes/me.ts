import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import type { MeDTO } from '@kinsopa/shared';
import { db } from '../db/client.js';
import { users, workspaces as workspaceTable } from '../db/schema.js';
import { badRequest, unavailable } from '../lib/errors.js';
import { deleteClerkUser } from '../auth/clerk.js';
import { countOwnedWorkspaces, getPlan } from '../services/limits.js';
import { findSubscription, getEntitlement, toSubscriptionDTO } from '../services/subscriptions.js';
import { queueWorkspaceObjects } from '../publish/media-lifecycle.js';
import { revokeSubscription } from '../billing/polar.js';
import { listWorkspacesForUser, toSummaries } from '../services/workspaces.js';
import { recordAudit } from '../services/audit.js';

const deleteAccountSchema = z.object({ confirm: z.string().max(20) });

export const meRoutes: FastifyPluginAsync = async (app) => {
  app.get('/v1/me', async (request): Promise<MeDTO> => {
    const user = await request.server.requireUser(request);
    const workspaces = await listWorkspacesForUser(user.id);
    const entitlement = await getEntitlement(user.id);
    const plan = entitlement.planKey ? await getPlan(entitlement.planKey) : null;
    const summaries = await toSummaries(workspaces);
    // Open on a workspace that is unlocked, if there is one.
    const primary = summaries.find((workspace) => workspace.active) ?? summaries[0];

    return {
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        imageUrl: user.imageUrl,
      },
      workspaces: summaries,
      activeWorkspaceId: primary?.id ?? null,
      limits: {
        workspaceLimit: plan?.workspaceLimit ?? 0,
        userLimit: plan?.userLimit ?? 0,
        accountLimit: plan?.accountLimit ?? 0,
        workspacesUsed: await countOwnedWorkspaces(user.id),
      },
      subscription: toSubscriptionDTO(entitlement),
    };
  });

  app.delete('/v1/me', async (request, reply) => {
    const user = await request.server.requireUser(request);
    const parsed = deleteAccountSchema.safeParse(request.body ?? {});
    if (!parsed.success || parsed.data.confirm !== 'DELETE') {
      throw badRequest('Type DELETE to confirm.', [
        { field: 'confirm', message: 'Type DELETE to confirm.' },
      ]);
    }

    // Billing must stop before the account that manages it disappears.
    const subscription = await findSubscription(user.id);
    if (subscription?.providerSubscriptionId && subscription.status !== 'canceled') {
      try {
        await revokeSubscription(subscription.providerSubscriptionId);
      } catch (error) {
        request.log.error({ error: (error as Error).message }, 'subscription could not be revoked');
        throw unavailable(
          'We couldn’t cancel your subscription just now, so nothing was deleted. Please try again shortly.',
        );
      }
    }

    try {
      await deleteClerkUser(user.clerkId);
    } catch (error) {
      request.log.error(
        { err: { message: error instanceof Error ? error.message : 'unknown' } },
        'Clerk user deletion failed',
      );
      throw unavailable(
        'Your account could not be deleted yet. Please try again shortly.',
      );
    }

    await recordAudit({
      actorUserId: user.id,
      action: 'account.delete',
      targetType: 'user',
      targetId: user.id,
      ip: request.ip,
    });

    // Cascades to memberships, owned workspaces, posts, accounts and tokens.
    await db.transaction(async (tx) => {
      const owned = await tx
        .select({ id: workspaceTable.id })
        .from(workspaceTable)
        .where(eq(workspaceTable.ownerUserId, user.id));
      await queueWorkspaceObjects(
        tx,
        owned.map((workspace) => workspace.id),
      );
      await tx.delete(users).where(eq(users.id, user.id));
    });

    return reply.code(204).send();
  });
};
