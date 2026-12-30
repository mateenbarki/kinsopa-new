import type { PlatformAvailability } from './platforms.js';
import type { Role } from './roles.js';
import type { PostStatus, VariantStatus } from './index.js';

export interface UserDTO {
  id: string;
  email: string;
  name: string | null;
  imageUrl: string | null;
}

export interface WorkspaceSummaryDTO {
  id: string;
  name: string;
  slug: string;
  role: Role;
  /** Null when the workspace owner has no plan. */
  planKey: string | null;
  /** Whether the workspace owner's subscription unlocks it. */
  active: boolean;
  createdAt: string;
}

export interface SubscriptionDTO {
  active: boolean;
  planKey: string | null;
  /** Free access granted by an admin to testers and platform reviewers. */
  complimentary: boolean;
  status: string | null;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  /** True when there is a paid subscription that can be managed. */
  manageable: boolean;
}

export interface LimitsDTO {
  workspaceLimit: number;
  userLimit: number;
  accountLimit: number;
  workspacesUsed: number;
}

export interface MeDTO {
  user: UserDTO;
  workspaces: WorkspaceSummaryDTO[];
  activeWorkspaceId: string | null;
  limits: LimitsDTO;
  subscription: SubscriptionDTO;
}

export interface MemberDTO {
  userId: string;
  role: Role;
  name: string | null;
  email: string;
  imageUrl: string | null;
  joinedAt: string;
}

export interface InvitationDTO {
  id: string;
  email: string;
  role: Role;
  createdAt: string;
  expiresAt: string;
  acceptedAt: string | null;
  /** Only present on the create response, so the owner can copy the link. */
  inviteUrl?: string;
}

export interface SocialAccountDTO {
  id: string;
  platform: string;
  displayName: string;
  externalId: string;
  avatarUrl: string | null;
  status: 'connected' | 'expiring' | 'reconnect_needed' | 'permission_missing' | 'disconnected';
  tokenExpiresAt: string | null;
  lastCheckedAt: string | null;
  createdAt: string;
}

export interface PostVariantDTO {
  id: string;
  socialAccountId: string | null;
  /** Present on account versions so the UI can label each row without guessing. */
  platform: string | null;
  accountName: string | null;
  isOriginal: boolean;
  customized: boolean;
  body: string;
  hashtags: string[];
  linkUrl: string | null;
  altText: string | null;
  media: unknown[];
  options: Record<string, unknown>;
  status: VariantStatus;
  remoteUrl: string | null;
  errorCode: string | null;
  errorMessage: string | null;
}

export interface PostDTO {
  id: string;
  workspaceId: string;
  body: string;
  hashtags: string[];
  status: PostStatus;
  createdAt: string;
  updatedAt: string;
  publishedAt: string | null;
  variants: PostVariantDTO[];
}

export interface UsageDTO {
  publishesThisMonth: number;
  accounts: number;
  accountLimit: number;
  members: number;
  userLimit: number;
  workspaces: number;
  workspaceLimit: number;
}

export interface PlanDTO {
  key: string;
  name: string;
  priceMonthlyCents: number;
  priceYearlyCents: number;
  workspaceLimit: number;
  userLimit: number;
  accountLimit: number;
  features: string[];
}

export interface PlatformStatusDTO extends PlatformAvailability {
  label: string;
}

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    fields?: { field: string; message: string }[];
  };
}
