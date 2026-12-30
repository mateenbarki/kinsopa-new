export const ROLES = ['owner', 'admin', 'editor', 'viewer'] as const;

export type Role = (typeof ROLES)[number];

export const ROLE_LABELS: Record<Role, string> = {
  owner: 'Owner',
  admin: 'Admin',
  editor: 'Editor',
  viewer: 'Viewer',
};

export const ROLE_DESCRIPTIONS: Record<Role, string> = {
  owner: 'Full access, including billing and deleting the workspace.',
  admin: 'Manage members, connections and content.',
  editor: 'Create, edit and publish posts.',
  viewer: 'Read posts and connections. Cannot change anything.',
};

export type Permission =
  | 'workspace:read'
  | 'workspace:update'
  | 'workspace:delete'
  | 'member:read'
  | 'member:manage'
  | 'invitation:manage'
  | 'connection:read'
  | 'connection:manage'
  | 'post:read'
  | 'post:write'
  | 'post:delete'
  | 'billing:manage';

const PERMISSIONS: Record<Role, readonly Permission[]> = {
  owner: [
    'workspace:read',
    'workspace:update',
    'workspace:delete',
    'member:read',
    'member:manage',
    'invitation:manage',
    'connection:read',
    'connection:manage',
    'post:read',
    'post:write',
    'post:delete',
    'billing:manage',
  ],
  admin: [
    'workspace:read',
    'workspace:update',
    'member:read',
    'member:manage',
    'invitation:manage',
    'connection:read',
    'connection:manage',
    'post:read',
    'post:write',
    'post:delete',
  ],
  editor: [
    'workspace:read',
    'member:read',
    'connection:read',
    'post:read',
    'post:write',
    'post:delete',
  ],
  viewer: ['workspace:read', 'member:read', 'connection:read', 'post:read'],
};

export function hasPermission(role: Role, permission: Permission): boolean {
  return PERMISSIONS[role].includes(permission);
}

/** Higher rank wins when comparing two members' roles. */
export function roleRank(role: Role): number {
  return ROLES.length - ROLES.indexOf(role);
}

/** You may only assign roles below your own rank, and only the owner is unique. */
export function canAssignRole(actor: Role, target: Role): boolean {
  if (target === 'owner') return false;
  return roleRank(actor) > roleRank(target);
}
