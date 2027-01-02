import type { PlatformAvailability } from './platforms.js';
import type { MediaFacts, PostTypeKey } from './postRules.js';
import type { Role } from './roles.js';
import type { LocalMediaNote } from './schemas.js';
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
  avatarUrl: string | null;
  isOriginal: boolean;
  customized: boolean;
  body: string;
  hashtags: string[];
  linkUrl: string | null;
  altText: string | null;
  media: PostMediaDTO[];
  options: Record<string, unknown>;
  status: VariantStatus;
  remoteUrl: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  /** Where this target stands, in the user's words. */
  statusDetail: string | null;
  attempts: number;
  /**
   * A stored file of this target has to be converted before its platform takes it. Only
   * the browser can do that.
   */
  needsPreparation: boolean;
}

/** One file attached to a post target, pointing at a stored asset. */
export interface PostMediaDTO {
  id: string;
  assetId: string | null;
  kind: 'image' | 'video';
  mimeType: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  durationSec: number | null;
  altText?: string;
  fit?: 'crop' | 'pad' | null;
  /** Short-lived signed preview URL, built by the API. */
  previewUrl?: string | null;
  /** Signed URL handed to the provider at publish time. */
  publicUrl?: string | null;
}

/** A file in the media store, after the pipeline read its real metadata. */
export interface MediaAssetDTO {
  id: string;
  kind: 'image' | 'video';
  mimeType: string;
  fileName: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  durationSec: number | null;
  videoCodec: string | null;
  audioCodec: string | null;
  status: 'uploading' | 'ready' | 'failed';
  errorMessage: string | null;
  previewUrl: string | null;
  createdAt: string;
}

/** What the server accepts, so the browser can prepare files that will fit. */
export interface MediaLimitsDTO {
  maxUploadBytes: number;
}

/** A stored file the browser may have to convert before a platform takes it. */
export interface StoredMediaDTO {
  assetId: string;
  fileName: string;
  /** What the API read from the stored bytes. */
  facts: MediaFacts;
  /** Signed and short-lived. */
  url: string;
}

export interface UploadSessionDTO {
  assetId: string;
  /** Bytes per part; the browser slices the file itself. */
  partSize: number;
  /** One signed URL per part that is still missing; `index` is its part number. */
  parts: { index: number; url: string }[];
  expiresAt: string;
}

export interface PostDTO {
  id: string;
  workspaceId: string;
  body: string;
  hashtags: string[];
  postType: PostTypeKey;
  status: PostStatus;
  createdAt: string;
  updatedAt: string;
  publishedAt: string | null;
  scheduledAt: string | null;
  timeZone: string | null;
  variants: PostVariantDTO[];
  /**
   * Files of a draft that were never uploaded: they exist only on the device where
   * it was saved. Names, not content.
   */
  localMedia: LocalMediaNote[];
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
