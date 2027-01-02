export * from './platforms.js';
export * from './postRules.js';
export * from './media/imageHeader.js';
export * from './media/videoHeader.js';
export * from './media/plan.js';
export * from './roles.js';
export * from './plans.js';
export * from './schemas.js';
export * from './dto.js';
export * from './polar.js';

export type PostStatus =
  | 'draft'
  | 'queued'
  | 'publishing'
  | 'processing'
  | 'published'
  | 'partially_published'
  | 'failed'
  | 'needs_review';

export type VariantStatus =
  | 'draft'
  | 'queued'
  | 'publishing'
  | 'processing'
  | 'published'
  | 'failed'
  | 'needs_review';

export type SocialAccountStatus =
  | 'connected'
  | 'expiring'
  | 'reconnect_needed'
  | 'permission_missing'
  | 'disconnected';

/**
 * A post's status is derived from its variants — it is never set by hand.
 * Publishing itself arrives in phase 3; the rule lives here so the API and the
 * UI agree from day one.
 */
export function derivePostStatus(statuses: VariantStatus[]): PostStatus {
  if (statuses.length === 0) return 'draft';
  if (statuses.every((status) => status === 'draft')) return 'draft';
  if (statuses.every((status) => status === 'published')) return 'published';
  if (statuses.some((status) => status === 'published')) return 'partially_published';
  if (statuses.some((status) => status === 'needs_review')) return 'needs_review';
  if (statuses.some((status) => status === 'failed')) return 'failed';
  if (statuses.some((status) => status === 'publishing')) return 'publishing';
  if (statuses.some((status) => status === 'processing')) return 'processing';
  return 'queued';
}
