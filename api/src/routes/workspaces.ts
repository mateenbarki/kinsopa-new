import type { FastifyPluginAsync } from 'fastify';
import {
  createWorkspaceSchema,
  updateMemberRoleSchema,
  updateWorkspaceSchema,
  type MemberDTO,
  type WorkspaceSummaryDTO,
} from '@kinsopa/shared';
import { requestIp, requireWorkspaceAccess } from '../lib/access.js';
import { conflict } from '../lib/errors.js';
import {
  createWorkspace,
  deleteWorkspace,
  getWorkspaceSummary,
  listWorkspacesForUser,
  renameWorkspace,
} from '../services/workspaces.js';
import { getPlan, workspaceUsage } from '../services/limits.js';
import { listMembers, leaveWorkspace, removeMember, updateMemberRole } from '../services/members.js';
import { recordAudit } from '../services/audit.js';

export const workspaceRoutes: FastifyPluginAsync = async (app) => {
  app.get('/v1/workspaces', async (request): Promise<{ workspaces: WorkspaceSummaryDTO[] }> => {
    const user = await request.server.requireUser(request);
    const rows = await listWorkspacesForUser(user.id);
    return {
      workspaces: rows.map((row) => ({
        id: row.id,
        name: row.name,
        slug: row.slug,
        role: row.role,
        planKey: row.planKey,
        createdAt: row.createdAt.toISOString(),
      })),
    };
  });

  app.post('/v1/workspaces', async (request, reply) => {
    const user = await request.server.requireUser(request);
    const body = createWorkspaceSchema.parse(request.body ?? {});
    const workspace = await createWorkspace({ userId: user.id, name: body.name });

    await recordAudit({
      workspaceId: workspace.id,
      actorUserId: user.id,
      action: 'workspace.create',
      targetType: 'workspace',
      targetId: workspace.id,
      ip: requestIp(request),
    });

    return reply.code(201).send({
      workspace: {
        id: workspace.id,
        name: workspace.name,
        slug: workspace.slug,
        role: 'owner',
        planKey: workspace.planKey,
        createdAt: workspace.createdAt.toISOString(),
      },
    });
  });

  app.get('/v1/workspaces/:workspaceId', async (request) => {
    const { workspace } = await requireWorkspaceAccess(request, 'workspace:read');
    const { plan } = await getWorkspaceSummary(workspace.id);
    const usage = await workspaceUsage(workspace.id);

    return {
      workspace: {
        id: workspace.id,
        name: workspace.name,
        slug: workspace.slug,
        planKey: workspace.planKey,
        createdAt: workspace.createdAt.toISOString(),
      },
      plan,
      usage: {
        ...usage,
        accountLimit: plan.accountLimit,
        userLimit: plan.userLimit,
        publishesPerMonth: plan.publishesPerMonth,
      },
    };
  });

  app.patch('/v1/workspaces/:workspaceId', async (request) => {
    const { user, workspace } = await requireWorkspaceAccess(request, 'workspace:update');
    const body = updateWorkspaceSchema.parse(request.body ?? {});
    const updated = await renameWorkspace(workspace.id, body.name);

    await recordAudit({
      workspaceId: workspace.id,
      actorUserId: user.id,
      action: 'workspace.rename',
      targetType: 'workspace',
      targetId: workspace.id,
      ip: requestIp(request),
    });

    return { workspace: { id: updated.id, name: updated.name, slug: updated.slug } };
  });

  app.delete('/v1/workspaces/:workspaceId', async (request, reply) => {
    const { user, workspace } = await requireWorkspaceAccess(request, 'workspace:delete');

    await recordAudit({
      actorUserId: user.id,
      action: 'workspace.delete',
      targetType: 'workspace',
      targetId: workspace.id,
      metadata: { name: workspace.name },
      ip: requestIp(request),
    });

    await deleteWorkspace(workspace.id);
    return reply.code(204).send();
  });

  app.get('/v1/workspaces/:workspaceId/members', async (request): Promise<{ members: MemberDTO[] }> => {
    const { workspace } = await requireWorkspaceAccess(request, 'member:read');
    const members = await listMembers(workspace.id);
    return {
      members: members.map((member) => ({
        userId: member.userId,
        role: member.role,
        name: member.name,
        email: member.email,
        imageUrl: member.imageUrl,
        joinedAt: member.joinedAt.toISOString(),
      })),
    };
  });

  app.patch('/v1/workspaces/:workspaceId/members/:userId', async (request) => {
    const { user, workspace, role } = await requireWorkspaceAccess(request, 'member:manage');
    const { userId } = request.params as { userId: string };
    const body = updateMemberRoleSchema.parse(request.body ?? {});

    if (userId === user.id) throw conflict('You cannot change your own role.');

    await updateMemberRole({
      workspaceId: workspace.id,
      actorRole: role,
      actorUserId: user.id,
      targetUserId: userId,
      role: body.role,
    });

    await recordAudit({
      workspaceId: workspace.id,
      actorUserId: user.id,
      action: 'member.role_update',
      targetType: 'user',
      targetId: userId,
      metadata: { role: body.role },
      ip: requestIp(request),
    });

    return { ok: true };
  });

  app.delete('/v1/workspaces/:workspaceId/members/:userId', async (request, reply) => {
    const { user, workspace, role } = await requireWorkspaceAccess(request, 'member:manage');
    const { userId } = request.params as { userId: string };

    await removeMember({
      workspaceId: workspace.id,
      actorRole: role,
      actorUserId: user.id,
      targetUserId: userId,
    });

    await recordAudit({
      workspaceId: workspace.id,
      actorUserId: user.id,
      action: 'member.remove',
      targetType: 'user',
      targetId: userId,
      ip: requestIp(request),
    });

    return reply.code(204).send();
  });

  app.post('/v1/workspaces/:workspaceId/leave', async (request, reply) => {
    const { user, workspace } = await requireWorkspaceAccess(request, 'workspace:read');
    await leaveWorkspace(workspace.id, user.id);
    return reply.code(204).send();
  });

  app.get('/v1/workspaces/:workspaceId/usage', async (request) => {
    const { workspace } = await requireWorkspaceAccess(request, 'workspace:read');
    const plan = await getPlan(workspace.planKey);
    const usage = await workspaceUsage(workspace.id);
    return {
      usage: {
        ...usage,
        accountLimit: plan.accountLimit,
        userLimit: plan.userLimit,
        publishesPerMonth: plan.publishesPerMonth,
        planKey: plan.key,
        planName: plan.name,
      },
    };
  });
};
