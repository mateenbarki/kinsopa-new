import type { FastifyRequest } from 'fastify';
import { hasPermission, type Permission, type Role } from '@kinsopa/shared';
import { env } from '../env.js';
import { badRequest, forbidden, notFound, unauthorized } from '../lib/errors.js';
import { requireMembership } from '../services/workspaces.js';
import { requireSubscription } from '../services/subscriptions.js';
import type { UserRow, WorkspaceRow } from '../db/schema.js';

/**
 * Everything except billing, settings and deletion needs the owner to have a
 * plan. Invitations grow the team, so they count as product use.
 */
const PAID_PERMISSIONS: readonly Permission[] = [
  'connection:read',
  'connection:manage',
  'post:read',
  'post:write',
  'post:delete',
  'invitation:manage',
];

export interface WorkspaceAccessContext {
  user: UserRow;
  workspace: WorkspaceRow;
  role: Role;
}

/**
 * The single entry point for workspace-scoped routes: signed in, a member, and
 * holding the permission the route needs. A non-member gets a 404 from
 * `requireMembership`, so workspace ids cannot be probed.
 */
export async function requireWorkspaceAccess(
  request: FastifyRequest,
  permission: Permission,
): Promise<WorkspaceAccessContext> {
  const user = await request.server.requireUser(request);
  const params = request.params as { workspaceId?: string };
  const workspaceId = params.workspaceId;
  if (!workspaceId) throw badRequest('A workspace is required.');

  const access = await requireMembership(user.id, workspaceId);
  if (!hasPermission(access.role, permission)) {
    throw forbidden('Your role in this workspace does not allow that.');
  }
  if (PAID_PERMISSIONS.includes(permission)) {
    await requireSubscription(access.workspace.ownerUserId);
  }

  return { user, workspace: access.workspace, role: access.role };
}

/**
 * An operator of this server, by Clerk user id. Anyone else who is signed in gets
 * the answer an unknown route gives. Nothing is read from or written to the database.
 */
export function requireAdministrator(request: FastifyRequest): void {
  if (!request.authUserId) throw unauthorized();
  if (!env.ADMIN_USER_IDS.includes(request.authUserId)) {
    throw notFound('That endpoint does not exist.');
  }
}

export function requestIp(request: FastifyRequest): string | null {
  return request.ip ?? null;
}
