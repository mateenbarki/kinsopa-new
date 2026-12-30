import type { FastifyPluginAsync } from 'fastify';
import { canAssignRole, inviteMemberSchema, type InvitationDTO } from '@kinsopa/shared';
import { requestIp, requireWorkspaceAccess } from '../lib/access.js';
import { allowedOrigins } from '../env.js';
import { forbidden, notFound } from '../lib/errors.js';
import {
  acceptInvitation,
  createInvitation,
  findInvitationByToken,
  listInvitations,
  revokeInvitation,
} from '../services/invitations.js';
import { recordAudit } from '../services/audit.js';
import { requireSubscription } from '../services/subscriptions.js';

function webOrigin(): string {
  return allowedOrigins[0] ?? 'http://localhost:3000';
}

export const invitationRoutes: FastifyPluginAsync = async (app) => {
  app.get(
    '/v1/workspaces/:workspaceId/invitations',
    async (request): Promise<{ invitations: InvitationDTO[] }> => {
      const { workspace } = await requireWorkspaceAccess(request, 'member:manage');
      const invitations = await listInvitations(workspace.id);
      return {
        invitations: invitations.map((invitation) => ({
          id: invitation.id,
          email: invitation.email,
          role: invitation.role,
          createdAt: invitation.createdAt.toISOString(),
          expiresAt: invitation.expiresAt.toISOString(),
          acceptedAt: invitation.acceptedAt?.toISOString() ?? null,
        })),
      };
    },
  );

  app.post('/v1/workspaces/:workspaceId/invitations', async (request, reply) => {
    const { user, workspace, role } = await requireWorkspaceAccess(request, 'invitation:manage');
    const body = inviteMemberSchema.parse(request.body ?? {});

    if (!canAssignRole(role, body.role)) {
      throw forbidden('You cannot invite someone with that role.');
    }

    const invitation = await createInvitation({
      workspaceId: workspace.id,
      planKey: await requireSubscription(workspace.ownerUserId),
      actorUserId: user.id,
      email: body.email,
      role: body.role,
      webOrigin: webOrigin(),
    });

    await recordAudit({
      workspaceId: workspace.id,
      actorUserId: user.id,
      action: 'invitation.create',
      targetType: 'invitation',
      targetId: invitation.id,
      metadata: { role: body.role },
      ip: requestIp(request),
    });

    return reply.code(201).send({
      invitation: {
        id: invitation.id,
        email: invitation.email,
        role: invitation.role,
        createdAt: invitation.createdAt.toISOString(),
        expiresAt: invitation.expiresAt.toISOString(),
        acceptedAt: null,
        inviteUrl: invitation.inviteUrl,
      },
    });
  });

  app.delete(
    '/v1/workspaces/:workspaceId/invitations/:invitationId',
    async (request, reply) => {
      const { workspace } = await requireWorkspaceAccess(request, 'invitation:manage');
      const { invitationId } = request.params as { invitationId: string };
      await revokeInvitation(workspace.id, invitationId);
      return reply.code(204).send();
    },
  );

  app.get('/v1/invitations/:token', async (request) => {
    const user = await request.server.requireUser(request);
    const { token } = request.params as { token: string };
    const invitation = await findInvitationByToken(token);
    if (!invitation) throw notFound('This invitation link is not valid.');

    return {
      invitation: {
        workspaceName: invitation.workspaceName,
        email: invitation.email,
        role: invitation.role,
        expiresAt: invitation.expiresAt.toISOString(),
        expired: invitation.expiresAt.getTime() < Date.now(),
        accepted: Boolean(invitation.acceptedAt),
        matchesSignedInEmail: invitation.email.toLowerCase() === user.email.toLowerCase(),
      },
    };
  });

  app.post('/v1/invitations/:token/accept', async (request) => {
    const user = await request.server.requireUser(request);
    const { token } = request.params as { token: string };

    const result = await acceptInvitation({
      token,
      userId: user.id,
      userEmail: user.email,
    });

    await recordAudit({
      workspaceId: result.workspaceId,
      actorUserId: user.id,
      action: 'invitation.accept',
      targetType: 'invitation',
      ip: requestIp(request),
    });

    return { workspaceId: result.workspaceId };
  });
};
