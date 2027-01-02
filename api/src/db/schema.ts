import {
  bigint,
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

export const roleEnum = pgEnum('role', ['owner', 'admin', 'editor', 'viewer']);

export const platformEnum = pgEnum('platform', [
  'facebook',
  'instagram',
  'threads',
  'linkedin',
  'youtube',
  'tiktok',
  'x',
  'pinterest',
]);

export const socialAccountStatusEnum = pgEnum('social_account_status', [
  'connected',
  'expiring',
  'reconnect_needed',
  'permission_missing',
  'disconnected',
]);

export const postStatusEnum = pgEnum('post_status', [
  'draft',
  'queued',
  'publishing',
  'processing',
  'published',
  'partially_published',
  'failed',
  'needs_review',
]);

export const variantStatusEnum = pgEnum('variant_status', [
  'draft',
  'queued',
  'publishing',
  'processing',
  'published',
  'failed',
  'needs_review',
]);

export const publishJobStatusEnum = pgEnum('publish_job_status', [
  'queued',
  'running',
  'succeeded',
  'failed',
  'needs_review',
  'cancelled',
]);

export const attemptOutcomeEnum = pgEnum('publish_attempt_outcome', [
  'succeeded',
  'failed',
  'needs_review',
  'unknown',
]);

export const subscriptionStatusEnum = pgEnum('subscription_status', [
  'active',
  'trialing',
  'past_due',
  'canceled',
  'refunded',
  'incomplete',
]);

export const usageKindEnum = pgEnum('usage_kind', ['publish']);

export const mediaAssetStatusEnum = pgEnum('media_asset_status', [
  'uploading',
  'ready',
  'failed',
]);

const createdAt = timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = timestamp('updated_at', { withTimezone: true }).notNull().defaultNow();

export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    clerkId: text('clerk_id').notNull(),
    email: text('email').notNull(),
    name: text('name'),
    imageUrl: text('image_url'),
    /** Granted by an admin to testers and platform reviewers. */
    complimentaryAccess: boolean('complimentary_access').notNull().default(false),
    createdAt,
    updatedAt,
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => [uniqueIndex('users_clerk_id_uq').on(table.clerkId)],
);

export const plans = pgTable(
  'plans',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    key: text('key').notNull(),
    name: text('name').notNull(),
    priceMonthlyCents: integer('price_monthly_cents').notNull().default(0),
    workspaceLimit: integer('workspace_limit').notNull().default(1),
    userLimit: integer('user_limit').notNull().default(1),
    accountLimit: integer('account_limit').notNull().default(3),
    features: text('features').array().notNull().default(sql`'{}'::text[]`),
    sort: integer('sort').notNull().default(0),
    createdAt,
  },
  (table) => [uniqueIndex('plans_key_uq').on(table.key)],
);

export const workspaces = pgTable(
  'workspaces',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    ownerUserId: uuid('owner_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt,
    updatedAt,
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('workspaces_slug_uq').on(table.slug),
    index('workspaces_owner_idx').on(table.ownerUserId),
  ],
);

export const memberships = pgTable(
  'memberships',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: roleEnum('role').notNull().default('viewer'),
    createdAt,
    updatedAt,
  },
  (table) => [
    uniqueIndex('memberships_workspace_user_uq').on(table.workspaceId, table.userId),
    index('memberships_user_idx').on(table.userId),
  ],
);

export const invitations = pgTable(
  'invitations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    role: roleEnum('role').notNull().default('viewer'),
    token: text('token').notNull(),
    invitedByUserId: uuid('invited_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
    createdAt,
  },
  (table) => [
    uniqueIndex('invitations_token_uq').on(table.token),
    index('invitations_workspace_idx').on(table.workspaceId),
  ],
);

export const socialAccounts = pgTable(
  'social_accounts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    platform: platformEnum('platform').notNull(),
    externalId: text('external_id').notNull(),
    displayName: text('display_name').notNull(),
    avatarUrl: text('avatar_url'),
    status: socialAccountStatusEnum('status').notNull().default('connected'),
    scopes: text('scopes').array().notNull().default(sql`'{}'::text[]`),
    tokenExpiresAt: timestamp('token_expires_at', { withTimezone: true }),
    lastCheckedAt: timestamp('last_checked_at', { withTimezone: true }),
    metadata: jsonb('metadata').notNull().default(sql`'{}'::jsonb`),
    createdAt,
    updatedAt,
  },
  (table) => [
    uniqueIndex('social_accounts_workspace_platform_external_uq').on(
      table.workspaceId,
      table.platform,
      table.externalId,
    ),
  ],
);

/** Tokens never live on social_accounts: this row is the only place, encrypted. */
export const socialCredentials = pgTable('social_credentials', {
  socialAccountId: uuid('social_account_id')
    .primaryKey()
    .references(() => socialAccounts.id, { onDelete: 'cascade' }),
  ciphertext: text('ciphertext').notNull(),
  iv: text('iv').notNull(),
  authTag: text('auth_tag').notNull(),
  keyVersion: integer('key_version').notNull().default(1),
  updatedAt,
});

export const oauthStates = pgTable(
  'oauth_states',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    state: text('state').notNull(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    platform: platformEnum('platform').notNull(),
    codeVerifier: text('code_verifier'),
    redirectTo: text('redirect_to'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    createdAt,
  },
  (table) => [uniqueIndex('oauth_states_state_uq').on(table.state)],
);

export const accountGroups = pgTable('account_groups', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: uuid('workspace_id')
    .notNull()
    .references(() => workspaces.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  createdByUserId: uuid('created_by_user_id').references(() => users.id, {
    onDelete: 'set null',
  }),
  createdAt,
});

export const accountGroupMembers = pgTable(
  'account_group_members',
  {
    groupId: uuid('group_id')
      .notNull()
      .references(() => accountGroups.id, { onDelete: 'cascade' }),
    socialAccountId: uuid('social_account_id')
      .notNull()
      .references(() => socialAccounts.id, { onDelete: 'cascade' }),
  },
  (table) => [
    uniqueIndex('account_group_members_uq').on(table.groupId, table.socialAccountId),
  ],
);

export const posts = pgTable(
  'posts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    authorUserId: uuid('author_user_id').references(() => users.id, { onDelete: 'set null' }),
    body: text('body').notNull().default(''),
    hashtags: text('hashtags').array().notNull().default(sql`'{}'::text[]`),
    status: postStatusEnum('status').notNull().default('draft'),
    /** Set when the post is scheduled; the worker releases the jobs at this time. */
    scheduledAt: timestamp('scheduled_at', { withTimezone: true }),
    /** The zone the user scheduled in. Display only — the instant above is absolute. */
    timeZone: text('time_zone'),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    createdAt,
    updatedAt,
  },
  (table) => [
    index('posts_workspace_created_idx').on(table.workspaceId, table.createdAt),
    index('posts_workspace_status_idx').on(table.workspaceId, table.status),
  ],
);

export const postVariants = pgTable(
  'post_variants',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    postId: uuid('post_id')
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    socialAccountId: uuid('social_account_id').references(() => socialAccounts.id, {
      onDelete: 'set null',
    }),
    isOriginal: boolean('is_original').notNull().default(false),
    customized: boolean('customized').notNull().default(false),
    body: text('body').notNull().default(''),
    hashtags: text('hashtags').array().notNull().default(sql`'{}'::text[]`),
    linkUrl: text('link_url'),
    altText: text('alt_text'),
    media: jsonb('media').notNull().default(sql`'[]'::jsonb`),
    options: jsonb('options').notNull().default(sql`'{}'::jsonb`),
    status: variantStatusEnum('status').notNull().default('draft'),
    remoteUrl: text('remote_url'),
    remoteContainerId: text('remote_container_id'),
    errorCode: text('error_code'),
    errorMessage: text('error_message'),
    createdAt,
    updatedAt,
  },
  (table) => [
    uniqueIndex('post_variants_post_account_uq').on(table.postId, table.socialAccountId),
    uniqueIndex('post_variants_one_original_uq')
      .on(table.postId)
      .where(sql`${table.isOriginal}`),
    index('post_variants_post_idx').on(table.postId),
  ],
);

/**
 * A file the user uploaded, as the pipeline found it. `storageKey` is the
 * file exactly as it was uploaded. What a platform needs is prepared in the browser, and
 * every prepared version is an asset of its own.
 */
export const mediaAssets = pgTable(
  'media_assets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    kind: text('kind').notNull(),
    fileName: text('file_name').notNull(),
    mime: text('mime').notNull(),
    sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
    storageKey: text('storage_key').notNull(),
    width: integer('width'),
    height: integer('height'),
    durationSec: doublePrecision('duration_sec'),
    videoCodec: text('video_codec'),
    audioCodec: text('audio_codec'),
    status: mediaAssetStatusEnum('status').notNull().default('uploading'),
    errorMessage: text('error_message'),
    metadata: jsonb('metadata').notNull().default(sql`'{}'::jsonb`),
    createdAt,
    updatedAt,
  },
  (table) => [
    index('media_assets_workspace_idx').on(table.workspaceId, table.createdAt),
    uniqueIndex('media_assets_storage_key_uq').on(table.storageKey),
  ],
);

/**
 * Copies that earlier versions of the API converted. Nothing is added any more: the
 * browser converts, and what it makes is an asset of its own.
 */
export const mediaRenders = pgTable(
  'media_renders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    assetId: uuid('asset_id')
      .notNull()
      .references(() => mediaAssets.id, { onDelete: 'cascade' }),
    profile: text('profile').notNull(),
    storageKey: text('storage_key').notNull(),
    mime: text('mime').notNull(),
    sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
    width: integer('width'),
    height: integer('height'),
    durationSec: doublePrecision('duration_sec'),
    createdAt,
  },
  (table) => [uniqueIndex('media_renders_asset_profile_uq').on(table.assetId, table.profile)],
);

export const tempUploads = pgTable(
  'temp_uploads',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    path: text('path').notNull(),
    sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
    mime: text('mime').notNull(),
    checksum: text('checksum'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt,
  },
  (table) => [
    index('temp_uploads_expires_idx').on(table.expiresAt),
    uniqueIndex('temp_uploads_path_uq').on(table.path),
  ],
);

export const publishJobs = pgTable(
  'publish_jobs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    postId: uuid('post_id')
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    variantId: uuid('variant_id')
      .notNull()
      .references(() => postVariants.id, { onDelete: 'cascade' }),
    socialAccountId: uuid('social_account_id')
      .notNull()
      .references(() => socialAccounts.id, { onDelete: 'cascade' }),
    idempotencyKey: text('idempotency_key').notNull(),
    status: publishJobStatusEnum('status').notNull().default('queued'),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(3),
    nextRunAt: timestamp('next_run_at', { withTimezone: true }),
    lastErrorCode: text('last_error_code'),
    lastErrorMessage: text('last_error_message'),
    createdAt,
    updatedAt,
  },
  (table) => [
    uniqueIndex('publish_jobs_idempotency_uq').on(table.idempotencyKey),
    index('publish_jobs_status_idx').on(table.status, table.nextRunAt),
  ],
);

export const mediaObjectStateEnum = pgEnum('media_object_state', [
  'stored',
  'deleting',
  'deleted',
  'failed',
]);

export const mediaObjectRefStateEnum = pgEnum('media_object_ref_state', ['held', 'released']);

/**
 * One temporary object in the media store (a platform render waiting to be
 * downloaded), with its own deletion state.
 *
 * There is no foreign key on `workspaceId`, `assetId`, `postId` or `jobId` on
 * purpose: the cleanup sweep must still find the object after the post, the
 * asset or the whole workspace has been deleted, otherwise the bytes would stay
 * in the bucket until the lifecycle rule caught them.
 */
export const mediaObjects = pgTable(
  'media_objects',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id').notNull(),
    assetId: uuid('asset_id'),
    postId: uuid('post_id'),
    /** The publishing job that produced the object; its key lives under this id. */
    jobId: uuid('job_id'),
    key: text('key').notNull(),
    profile: text('profile').notNull(),
    mime: text('mime').notNull(),
    sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
    state: mediaObjectStateEnum('state').notNull().default('stored'),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }),
    /** Hard cutoff: the 24-hour lifecycle rule removes the object at this age. */
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    lastError: text('last_error'),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt,
    updatedAt,
  },
  (table) => [
    uniqueIndex('media_objects_key_uq').on(table.key),
    index('media_objects_state_idx').on(table.state, table.nextAttemptAt),
    index('media_objects_workspace_idx').on(table.workspaceId, table.createdAt),
    index('media_objects_post_idx').on(table.postId),
  ],
);

/**
 * One publishing destination's claim on an object. The object is deleted only
 * when no destination still holds it, so a post that goes to seven platforms
 * keeps its media until the last of them is finished.
 */
export const mediaObjectRefs = pgTable(
  'media_object_refs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    objectId: uuid('object_id')
      .notNull()
      .references(() => mediaObjects.id, { onDelete: 'cascade' }),
    publishJobId: uuid('publish_job_id')
      .notNull()
      .references(() => publishJobs.id, { onDelete: 'cascade' }),
    variantId: uuid('variant_id'),
    platform: platformEnum('platform'),
    state: mediaObjectRefStateEnum('state').notNull().default('held'),
    releasedAt: timestamp('released_at', { withTimezone: true }),
    createdAt,
    updatedAt,
  },
  (table) => [
    uniqueIndex('media_object_refs_object_job_uq').on(table.objectId, table.publishJobId),
    index('media_object_refs_job_idx').on(table.publishJobId, table.state),
  ],
);

export const publishAttempts = pgTable('publish_attempts', {
  id: uuid('id').primaryKey().defaultRandom(),
  jobId: uuid('job_id')
    .notNull()
    .references(() => publishJobs.id, { onDelete: 'cascade' }),
  attemptNo: integer('attempt_no').notNull(),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
  outcome: attemptOutcomeEnum('outcome'),
  errorCode: text('error_code'),
  errorMessage: text('error_message'),
  providerRef: text('provider_ref'),
  createdAt,
});

export const subscriptions = pgTable(
  'subscriptions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** The subscriber. Their plan unlocks every workspace they own. */
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    planKey: text('plan_key').notNull(),
    /** Polar's modified_at, so a late delivery cannot overwrite newer state. */
    providerModifiedAt: timestamp('provider_modified_at', { withTimezone: true }),
    provider: text('provider').notNull().default('polar'),
    providerCustomerId: text('provider_customer_id'),
    providerSubscriptionId: text('provider_subscription_id'),
    status: subscriptionStatusEnum('status').notNull().default('active'),
    currentPeriodEnd: timestamp('current_period_end', { withTimezone: true }),
    cancelAtPeriodEnd: boolean('cancel_at_period_end').notNull().default(false),
    createdAt,
    updatedAt,
  },
  (table) => [
    uniqueIndex('subscriptions_user_uq').on(table.userId),
    uniqueIndex('subscriptions_provider_sub_uq').on(table.providerSubscriptionId),
  ],
);

export const usageRecords = pgTable(
  'usage_records',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    kind: usageKindEnum('kind').notNull().default('publish'),
    /** The post id. One publish = one post, however many accounts receive it. */
    sourceId: text('source_id').notNull(),
    quantity: integer('quantity').notNull().default(1),
    createdAt,
  },
  (table) => [
    uniqueIndex('usage_records_kind_source_uq').on(table.kind, table.sourceId),
    index('usage_records_workspace_created_idx').on(table.workspaceId, table.createdAt),
  ],
);

export const webhookEvents = pgTable(
  'webhook_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    provider: text('provider').notNull(),
    eventId: text('event_id').notNull(),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
    processedAt: timestamp('processed_at', { withTimezone: true }),
  },
  (table) => [uniqueIndex('webhook_events_provider_event_uq').on(table.provider, table.eventId)],
);

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id').references(() => workspaces.id, {
      onDelete: 'cascade',
    }),
    actorUserId: uuid('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
    action: text('action').notNull(),
    targetType: text('target_type'),
    targetId: text('target_id'),
    metadata: jsonb('metadata').notNull().default(sql`'{}'::jsonb`),
    ip: text('ip'),
    createdAt,
  },
  (table) => [index('audit_logs_workspace_created_idx').on(table.workspaceId, table.createdAt)],
);

export type UserRow = typeof users.$inferSelect;
export type WorkspaceRow = typeof workspaces.$inferSelect;
export type MembershipRow = typeof memberships.$inferSelect;
export type PostRow = typeof posts.$inferSelect;
export type PostVariantRow = typeof postVariants.$inferSelect;
export type SocialAccountRow = typeof socialAccounts.$inferSelect;
export type PlanRow = typeof plans.$inferSelect;
