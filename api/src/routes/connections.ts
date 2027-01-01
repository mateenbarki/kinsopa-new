import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { requestIp, requireWorkspaceAccess } from '../lib/access.js';
import {
  createAccountGroup,
  deleteAccountGroup,
  disconnectAccount,
  listAccountGroups,
  listConnections,
} from '../services/connections.js';
import { startConnection } from '../services/oauth.js';
import { recordAudit } from '../services/audit.js';

const createGroupSchema = z.object({
  name: z.string().trim().min(2).max(40),
  accountIds: z.array(z.uuid()).max(75).default([]),
});

const startConnectionSchema = z.object({
  /** In-app path the user comes back to once the provider is done. */
  redirectTo: z.string().trim().max(200).optional(),
});

export const connectionRoutes: FastifyPluginAsync = async (app) => {
  app.get('/v1/workspaces/:workspaceId/connections', async (request) => {
    const { workspace } = await requireWorkspaceAccess(request, 'connection:read');
    const [accounts, groups] = await Promise.all([
      listConnections(workspace.id),
      listAccountGroups(workspace.id),
    ]);
    return { accounts, groups };
  });

  /**
   * Returns the provider's authorize URL instead of redirecting, because the
   * browser cannot send the session token on a top-level navigation.
   */
  app.post(
    '/v1/workspaces/:workspaceId/connections/:platform/start',
    { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (request) => {
      const { user, workspace } = await requireWorkspaceAccess(request, 'connection:manage');
      const { platform } = request.params as { platform: string };
      const body = startConnectionSchema.parse(request.body ?? {});

      return startConnection({
        workspaceId: workspace.id,
        userId: user.id,
        platform,
        redirectTo: body.redirectTo,
      });
    },
  );

  app.delete('/v1/workspaces/:workspaceId/connections/:accountId', async (request, reply) => {
    const { user, workspace } = await requireWorkspaceAccess(request, 'connection:manage');
    const { accountId } = request.params as { accountId: string };

    await disconnectAccount(workspace.id, accountId);

    await recordAudit({
      workspaceId: workspace.id,
      actorUserId: user.id,
      action: 'connection.disconnect',
      targetType: 'social_account',
      targetId: accountId,
      ip: requestIp(request),
    });

    return reply.code(204).send();
  });

  app.get('/v1/workspaces/:workspaceId/account-groups', async (request) => {
    const { workspace } = await requireWorkspaceAccess(request, 'connection:read');
    return { groups: await listAccountGroups(workspace.id) };
  });

  app.post('/v1/workspaces/:workspaceId/account-groups', async (request, reply) => {
    const { user, workspace } = await requireWorkspaceAccess(request, 'connection:manage');
    const body = createGroupSchema.parse(request.body ?? {});
    const group = await createAccountGroup({
      workspaceId: workspace.id,
      userId: user.id,
      name: body.name,
      accountIds: body.accountIds,
    });
    return reply.code(201).send({ group });
  });

  app.delete('/v1/workspaces/:workspaceId/account-groups/:groupId', async (request, reply) => {
    const { workspace } = await requireWorkspaceAccess(request, 'connection:manage');
    const { groupId } = request.params as { groupId: string };
    await deleteAccountGroup(workspace.id, groupId);
    return reply.code(204).send();
  });
};
