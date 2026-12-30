import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import type { MeDTO } from '@kinsopa/shared';
import { db } from '../db/client.js';
import { users } from '../db/schema.js';
import { badRequest, unavailable } from '../lib/errors.js';
import { deleteClerkUser } from '../auth/clerk.js';
import { countOwnedWorkspaces, getPlan, workspaceLimitForUser } from '../services/limits.js';
import { listWorkspacesForUser } from '../services/workspaces.js';
import { recordAudit } from '../services/audit.js';

const deleteAccountSchema = z.object({ confirm: z.string().max(20) });

export const meRoutes: FastifyPluginAsync = async (app) => {
  app.get('/v1/me', async (request): Promise<MeDTO> => {
    const user = await request.server.requireUser(request);
    const workspaces = await listWorkspacesForUser(user.id);
    const workspaceLimit = await workspaceLimitForUser(user.id);
    const workspacesUsed = await countOwnedWorkspaces(user.id);

    const primary = workspaces[0];
    const plan = await getPlan(primary?.planKey ?? 'free');

    return {
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        imageUrl: user.imageUrl,
      },
      workspaces: workspaces.map((workspace) => ({
        id: workspace.id,
        name: workspace.name,
        slug: workspace.slug,
        role: workspace.role,
        planKey: workspace.planKey,
        createdAt: workspace.createdAt.toISOString(),
      })),
      activeWorkspaceId: primary?.id ?? null,
      limits: {
        workspaceLimit,
        userLimit: plan.userLimit,
        accountLimit: plan.accountLimit,
        publishesPerMonth: plan.publishesPerMonth,
        workspacesUsed,
      },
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

    try {
      await deleteClerkUser(user.clerkId);
    } catch (error) {
      request.log.error(
        { err: { message: error instanceof Error ? error.message : 'unknown' } },
        'Clerk user deletion failed',
      );
      throw unavailable(
        'Your sign-in account could not be deleted yet, so nothing was removed. Try again shortly.',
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
    await db.delete(users).where(eq(users.id, user.id));

    return reply.code(204).send();
  });
};
