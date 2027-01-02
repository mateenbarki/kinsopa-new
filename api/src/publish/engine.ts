import { and, desc, eq, inArray, isNotNull, notInArray, sql } from 'drizzle-orm';
import {
  captionLimitFor,
  checkTarget,
  derivePostStatus,
  isPostTypeKey,
  planMedia,
  type MediaFacts,
  type PlatformKey,
  type PostTypeKey,
  type PublishTargetInput,
  type VariantStatus,
} from '@kinsopa/shared';
import { db } from '../db/client.js';
import {
  postVariants,
  posts,
  publishAttempts,
  publishJobs,
  socialAccounts,
} from '../db/schema.js';
import { ApiError, badRequest, conflict, notFound } from '../lib/errors.js';
import { ReconnectNeededError, accessTokenFor, markReconnectNeeded } from '../services/tokens.js';
import { redact } from '../media/r2-errors.js';
import { scrub } from './adapters/http.js';
import { adapterFor } from './adapters/index.js';
import type { AdapterResult, PublishContext, PublishLogger } from './adapters/types.js';
import { preparationMessage, verifiedFactsFor } from '../services/media.js';
import { prepareMedia } from './media.js';
import { assetIdsOf, lockAssets, releaseVariantAssets } from './asset-retention.js';
import { releaseJobObjects } from './media-lifecycle.js';

/**
 * The publishing engine.
 *
 * Everything that turns a saved post into provider calls lives here: storing the
 * per-account targets, checking them against the shared rules, queueing one job
 * per account, claiming those jobs, and writing what happened back onto the
 * variant, the job, the attempt log and the post.
 *
 * Rules this file keeps:
 *
 * - **One job per account.** A failure in one job never touches another, and the
 *   post status is always derived from its variants, never set by hand.
 * - **Never post twice.** A job is claimed with `FOR UPDATE SKIP LOCKED`; a
 *   publish whose outcome we never read becomes `processing` with its container
 *   id, and is resolved by polling instead of being retried.
 * - **No token ever leaves the process.** `accessTokenFor` hands one out for a
 *   single call; it is never logged, stored on a row or put in an error message.
 */

export interface JobLogger {
  info: (msg: string, extra?: Record<string, unknown>) => void;
  warn: (msg: string, extra?: Record<string, unknown>) => void;
  error: (msg: string, extra?: Record<string, unknown>) => void;
}

/** A logger that does nothing, for tests and for calls that pass no logger. */
export const silentLogger: JobLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

/**
 * Lets go of this destination's media: its hold on temporary copies, and the
 * uploaded files if no other destination or post still needs them. Bookkeeping must
 * never fail a publish: the sweep retries anything this misses.
 */
async function releaseMedia(
  jobId: string,
  log: JobLogger,
  variantId?: string,
): Promise<void> {
  try {
    await releaseJobObjects(jobId, log);
    if (variantId) await releaseVariantAssets(variantId, log);
  } catch (error) {
    log.warn('media release failed', {
      jobId,
      message: error instanceof Error ? scrub(error.message) : 'unknown error',
    });
  }
}

const DEFAULT_MAX_ATTEMPTS = 3;
/** The first retry waits a minute, then 5, then 25 — capped at half an hour. */
const BACKOFF_BASE_MS = 60_000;
const BACKOFF_FACTOR = 5;
const BACKOFF_CAP_MS = 30 * 60_000;
/**
 * A job still marked as running after this long belongs to a process that died. The
 * longest real attempt — a slow upload and the provider's own
 * processing — stays well below it.
 */
const STALLED_JOB_MINUTES = 60;
/** How long a processing variant is polled before a person has to look at it. */
const PROCESSING_MAX_AGE_MS = 30 * 60_000;
const POLL_DELAY_SECONDS = 20;
/**
 * Jobs run one after the other, so a call that never returns would hold back every other
 * post. Together these stay below STALLED_JOB_MINUTES: a job past that is really dead.
 * Changed by tests only.
 */
export const JOB_DEADLINES_MS = { prepare: 5 * 60_000, publish: 40 * 60_000 };

/** Provider codes that mean the stored credential is dead, not the content. */
const RECONNECT_CODES = new Set([
  '190',
  '102',
  'OAuthException',
  'access_token_invalid',
  'scope_not_authorized',
  'scope_permission_missed',
]);

type PostRow = typeof posts.$inferSelect;
type VariantRow = typeof postVariants.$inferSelect;
type AccountRow = typeof socialAccounts.$inferSelect;

// ---------------------------------------------------------------------------
// Small pure helpers (exported so the queue arithmetic can be tested)
// ---------------------------------------------------------------------------

/** Hashtags go below the body, one per line, `#` added when missing. */
export function composeCaption(body: string, hashtags: string[]): string {
  const tags = hashtags
    .map((tag) => tag.trim())
    .filter((tag) => tag.length > 0)
    .map((tag) => (tag.startsWith('#') ? tag : `#${tag}`))
    .filter((tag) => tag.length > 1);
  const text = body.trimEnd();
  if (tags.length === 0) return text;
  return `${text}${text.length > 0 ? '\n\n' : ''}${tags.join('\n')}`;
}

/**
 * The idempotency key of a variant's first publish job. The variant's edit time
 * is part of it, so publishing the same saved post twice is one job (the unique
 * index makes the second insert a no-op) while editing it produces a new one.
 */
export function jobIdempotencyKey(variantId: string, updatedAt: Date): string {
  return `${variantId}:${updatedAt.getTime()}`;
}

/** A retry is a new job identity, so the unique index cannot swallow it. */
export function retryIdempotencyKey(baseKey: string, nonce: string): string {
  return `${baseKey}:retry:${nonce}`;
}

/**
 * Backoff before the next attempt: `1 min * 5^attempt`, capped at 30 minutes.
 * `attempt` is zero-based — 0 is the wait after the first failure.
 */
export function backoffMsFor(attempt: number): number {
  const safeAttempt = Number.isFinite(attempt) ? Math.max(0, Math.floor(attempt)) : 0;
  return Math.min(BACKOFF_BASE_MS * BACKOFF_FACTOR ** safeAttempt, BACKOFF_CAP_MS);
}

function postTypeOf(variant: Pick<VariantRow, 'options'>): PostTypeKey {
  const value = (variant.options as Record<string, unknown> | null)?.postType;
  return isPostTypeKey(value) ? value : 'text';
}

function mediaItemsOf(variant: Pick<VariantRow, 'media'>): {
  assetId: string;
  kind: 'image' | 'video';
  fit: 'crop' | 'pad' | null;
}[] {
  const raw = Array.isArray(variant.media) ? variant.media : [];
  const items: { assetId: string; kind: 'image' | 'video'; fit: 'crop' | 'pad' | null }[] = [];
  for (const entry of raw as Record<string, unknown>[]) {
    const assetId = typeof entry.assetId === 'string' ? entry.assetId : null;
    if (!assetId) continue;
    const fit = entry.fit === 'crop' || entry.fit === 'pad' ? entry.fit : null;
    items.push({ assetId, kind: entry.kind === 'video' ? 'video' : 'image', fit });
  }
  return items;
}

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------

async function loadPostRow(workspaceId: string, postId: string): Promise<PostRow> {
  const rows = await db
    .select()
    .from(posts)
    .where(and(eq(posts.id, postId), eq(posts.workspaceId, workspaceId)))
    .limit(1);
  const row = rows[0];
  if (!row) throw notFound('Post not found.');
  return row;
}

async function loadVariants(postId: string): Promise<VariantRow[]> {
  return db.select().from(postVariants).where(eq(postVariants.postId, postId));
}

async function loadAccounts(
  workspaceId: string,
  accountIds: string[],
): Promise<Map<string, AccountRow>> {
  if (accountIds.length === 0) return new Map();
  const rows = await db
    .select()
    .from(socialAccounts)
    .where(
      and(eq(socialAccounts.workspaceId, workspaceId), inArray(socialAccounts.id, accountIds)),
    );
  return new Map(rows.map((row) => [row.id, row]));
}

/**
 * The statuses that decide the post's own status: one per account variant. The
 * Original is a template, not a destination, so it never counts.
 */
async function variantStatuses(postId: string): Promise<VariantStatus[]> {
  const rows = await db
    .select({ status: postVariants.status, accountId: postVariants.socialAccountId })
    .from(postVariants)
    .where(eq(postVariants.postId, postId));
  const accountStatuses = rows
    .filter((row) => row.accountId !== null)
    .map((row) => row.status);
  return accountStatuses.length > 0 ? accountStatuses : rows.map((row) => row.status);
}

/**
 * Recomputes `posts.status` from the variants, and stamps `published_at` once
 * every target has finished and at least one of them is live.
 */
export async function refreshPostStatus(postId: string): Promise<void> {
  const statuses = await variantStatuses(postId);
  const derived = derivePostStatus(statuses);
  const terminal = statuses.every(
    (status) => status === 'published' || status === 'failed' || status === 'needs_review',
  );
  const anyPublished = statuses.some((status) => status === 'published');
  const now = new Date();

  await db
    .update(posts)
    .set({
      status: derived,
      ...(terminal && anyPublished
        ? { publishedAt: sql`coalesce(${posts.publishedAt}, ${now})` }
        : {}),
      updatedAt: now,
    })
    .where(eq(posts.id, postId));
}

// ---------------------------------------------------------------------------
// Targets: saving and validating
// ---------------------------------------------------------------------------

export interface SaveTargetsInput {
  workspaceId: string;
  postId: string;
  postType: PostTypeKey;
  body: string;
  hashtags: string[];
  targets: PublishTargetInput[];
  scheduledAt?: Date | null;
  timeZone?: string | null;
}

interface StoredMediaItem {
  id: string;
  assetId: string;
  kind: 'image' | 'video';
  mimeType: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  durationSec: number | null;
  fit: 'crop' | 'pad' | null;
}

function storedMediaItem(
  assetId: string,
  fit: 'crop' | 'pad' | null,
  facts: Map<string, MediaFacts>,
): StoredMediaItem {
  const fact = facts.get(assetId);
  if (!fact) {
    throw badRequest('One of the files is no longer available. Upload it again.');
  }
  return {
    id: assetId,
    assetId,
    kind: fact.kind,
    mimeType: fact.mimeType,
    sizeBytes: fact.sizeBytes,
    width: fact.width ?? null,
    height: fact.height ?? null,
    durationSec: fact.durationSec ?? null,
    fit: fit ?? null,
  };
}

/**
 * Stores what the composer chose: the post's text and schedule, the per-account
 * body, hashtags, media and options, and the post type on every variant.
 *
 * Only a draft or a scheduled (queued) post can be saved. Saving a scheduled
 * post cancels the jobs that were waiting on the old content, so the next
 * `enqueuePublish` is the only thing that can run.
 */
export async function saveTargets(input: SaveTargetsInput): Promise<void> {
  const post = await loadPostRow(input.workspaceId, input.postId);
  if (post.status !== 'draft' && post.status !== 'queued') {
    throw badRequest('This post has already been sent.');
  }

  const accountIds = [...new Set(input.targets.map((target) => target.socialAccountId))];
  if (accountIds.length !== input.targets.length) {
    throw badRequest('Each account can only appear once.');
  }
  const accounts = await loadAccounts(input.workspaceId, accountIds);
  if (accounts.size !== accountIds.length) {
    throw badRequest('One of the selected accounts is not connected to this workspace.');
  }

  const assetIds = input.targets.flatMap((target) =>
    target.media.map((item) => item.assetId),
  );
  const facts = await verifiedFactsFor(input.workspaceId, assetIds);

  const existing = await loadVariants(input.postId);
  const original = existing.find((variant) => variant.isOriginal);
  const originalOptions = {
    ...((original?.options as Record<string, unknown> | null) ?? {}),
    postType: input.postType,
    // Publishing uploads every file, so nothing is left on the device only.
    localMedia: [],
  };

  await db.transaction(async (tx) => {
    const now = new Date();
    await lockAssets(tx, assetIds);

    await tx
      .update(posts)
      .set({
        body: input.body,
        hashtags: input.hashtags,
        ...(input.scheduledAt !== undefined ? { scheduledAt: input.scheduledAt } : {}),
        ...(input.timeZone !== undefined ? { timeZone: input.timeZone } : {}),
        updatedAt: now,
      })
      .where(eq(posts.id, input.postId));

    if (original) {
      await tx
        .update(postVariants)
        .set({ body: input.body, hashtags: input.hashtags, options: originalOptions, updatedAt: now })
        .where(eq(postVariants.id, original.id));
    } else {
      await tx.insert(postVariants).values({
        postId: input.postId,
        socialAccountId: null,
        isOriginal: true,
        body: input.body,
        hashtags: input.hashtags,
        media: [],
        options: originalOptions,
      });
    }

    for (const target of input.targets) {
      const media = target.media.map((item) =>
        storedMediaItem(item.assetId, item.fit ?? null, facts),
      );
      const previous = existing.find(
        (variant) => variant.socialAccountId === target.socialAccountId,
      );
      const options = {
        ...((previous?.options as Record<string, unknown> | null) ?? {}),
        ...target.options,
        postType: input.postType,
      };
      const customized =
        target.body !== input.body ||
        target.hashtags.join('\u0000') !== input.hashtags.join('\u0000');

      await tx
        .insert(postVariants)
        .values({
          postId: input.postId,
          socialAccountId: target.socialAccountId,
          isOriginal: false,
          customized,
          body: target.body,
          hashtags: target.hashtags,
          media,
          options,
        })
        .onConflictDoUpdate({
          target: [postVariants.postId, postVariants.socialAccountId],
          set: {
            body: target.body,
            hashtags: target.hashtags,
            media,
            customized,
            options: sql`coalesce(${postVariants.options}, '{}'::jsonb) || ${JSON.stringify(options)}::jsonb`,
            updatedAt: now,
          },
        });
    }

    // Accounts the user removed: their variant and any job for it go with them.
    if (accountIds.length > 0) {
      await tx
        .delete(postVariants)
        .where(
          and(
            eq(postVariants.postId, input.postId),
            isNotNull(postVariants.socialAccountId),
            notInArray(postVariants.socialAccountId, accountIds),
          ),
        );
    }

    // Editing a scheduled post retires the jobs that were waiting on the old text.
    if (post.status === 'queued') {
      await tx
        .update(publishJobs)
        .set({ status: 'cancelled', nextRunAt: null, updatedAt: now })
        .where(and(eq(publishJobs.postId, input.postId), eq(publishJobs.status, 'queued')));
      await tx
        .update(postVariants)
        .set({ status: 'draft', updatedAt: now })
        .where(and(eq(postVariants.postId, input.postId), eq(postVariants.status, 'queued')));
      // The worker may have taken a job since the post was read. A second job beside that
      // one would publish twice, so nothing of this save is kept.
      const [running] = await tx
        .select({ id: publishJobs.id })
        .from(publishJobs)
        .where(and(eq(publishJobs.postId, input.postId), eq(publishJobs.status, 'running')))
        .limit(1);
      if (running) throw conflict('This post is already being published.');
    }
  });
}

export interface TargetValidation {
  accountId: string;
  platform: PlatformKey;
  issues: { field: string; message: string }[];
}

/**
 * Everything that would stop these targets from publishing, per account. An
 * empty array means the post can be queued. The messages are platform-prefixed
 * by the route, not here.
 */
export async function validateTargets(input: {
  workspaceId: string;
  postType: PostTypeKey;
  targets: PublishTargetInput[];
}): Promise<TargetValidation[]> {
  const accountIds = [...new Set(input.targets.map((target) => target.socialAccountId))];
  const accounts = await loadAccounts(input.workspaceId, accountIds);
  if (accounts.size !== accountIds.length) {
    throw badRequest('One of the selected accounts is not connected to this workspace.');
  }

  const assetIds = input.targets.flatMap((target) => target.media.map((item) => item.assetId));
  const facts = await verifiedFactsFor(input.workspaceId, assetIds);

  const results: TargetValidation[] = [];

  for (const target of input.targets) {
    const account = accounts.get(target.socialAccountId)!;
    const platform = account.platform;
    const issues: { field: string; message: string }[] = [];

    if (!adapterFor(platform)) {
      issues.push({ field: 'platform', message: 'cannot be published through Kinsopa yet.' });
    }
    if (account.status === 'reconnect_needed') {
      issues.push({
        field: 'platform',
        message: 'needs to be reconnected before it can publish.',
      });
    }

    const media: MediaFacts[] = [];
    let missingFile = false;
    for (const item of target.media) {
      const fact = facts.get(item.assetId);
      if (!fact) {
        missingFile = true;
        continue;
      }
      // What the browser prepared is checked against what the stored bytes really are.
      const plan = planMedia({
        facts: { ...fact, fit: item.fit ?? fact.fit ?? null },
        platform,
        postType: input.postType,
      });
      media.push(plan.output);
      if (plan.action === 'convert' && !issues.some((issue) => issue.field === 'media')) {
        issues.push({ field: 'media', message: preparationMessage(platform, plan.reasons) });
      }
    }
    if (missingFile) {
      issues.push({
        field: 'media',
        message: 'refers to a file that is no longer available — upload it again.',
      });
    }

    issues.push(
      ...checkTarget({
        platform,
        postType: input.postType,
        caption: target.body,
        media,
      }),
    );

    // The published caption carries the hashtags too, so they must fit as well.
    if (input.postType !== 'story') {
      const limit = captionLimitFor(platform, input.postType);
      const full = composeCaption(target.body, target.hashtags);
      if (limit > 0 && full.length > limit && !issues.some((issue) => issue.field === 'caption')) {
        issues.push({
          field: 'caption',
          message: `the caption and its hashtags are ${full.length.toLocaleString('en-US')} characters; the limit is ${limit.toLocaleString('en-US')}.`,
        });
      }
    }

    if (issues.length > 0) results.push({ accountId: target.socialAccountId, platform, issues });
  }

  return results;
}

/** The composer's crop/pad choice for one file on one account. */
export async function setMediaFit(input: {
  workspaceId: string;
  postId: string;
  variantId: string;
  assetId: string;
  fit: 'crop' | 'pad' | null;
}): Promise<void> {
  await loadPostRow(input.workspaceId, input.postId);

  const rows = await db
    .select()
    .from(postVariants)
    .where(and(eq(postVariants.id, input.variantId), eq(postVariants.postId, input.postId)))
    .limit(1);
  const variant = rows[0];
  if (!variant) throw notFound('Post target not found.');

  const media = Array.isArray(variant.media) ? (variant.media as Record<string, unknown>[]) : [];
  let found = false;
  const updated = media.map((entry) => {
    if (entry.assetId !== input.assetId) return entry;
    found = true;
    return { ...entry, fit: input.fit };
  });
  if (!found) throw notFound('That file is not attached to this target.');

  await db
    .update(postVariants)
    .set({ media: updated, updatedAt: new Date() })
    .where(eq(postVariants.id, variant.id));
}

/**
 * Gives one target the files the browser prepared for it, in place of stored ones its
 * platform does not take. The post keeps its text and its schedule. Only files that need
 * nothing further are accepted, one for one.
 */
export async function replaceTargetMedia(input: {
  workspaceId: string;
  postId: string;
  variantId: string;
  media: { assetId: string; fit?: 'crop' | 'pad' | null }[];
}): Promise<void> {
  await loadPostRow(input.workspaceId, input.postId);
  const assetIds = input.media.map((item) => item.assetId);
  const facts = await verifiedFactsFor(input.workspaceId, assetIds);

  await db.transaction(async (tx) => {
    const [variant] = await tx
      .select()
      .from(postVariants)
      .where(and(eq(postVariants.id, input.variantId), eq(postVariants.postId, input.postId)))
      .for('update');
    if (!variant?.socialAccountId) throw notFound('Post target not found.');
    if (!['draft', 'queued', 'failed', 'needs_review'].includes(variant.status)) {
      throw conflict('This post is already being published.');
    }
    const [account] = await tx
      .select({ platform: socialAccounts.platform })
      .from(socialAccounts)
      .where(eq(socialAccounts.id, variant.socialAccountId));
    if (!account) throw notFound('Post target not found.');

    const current = mediaItemsOf(variant);
    if (current.length !== input.media.length) {
      throw badRequest('Every file of this post has to be replaced by exactly one file.');
    }
    await lockAssets(tx, assetIds);
    const media = input.media.map((item, index) => {
      const stored = storedMediaItem(item.assetId, item.fit ?? null, facts);
      if (stored.kind !== current[index]!.kind) {
        throw badRequest('A picture cannot replace a video, or the other way round.');
      }
      const plan = planMedia({
        facts: { ...facts.get(item.assetId)!, fit: stored.fit },
        platform: account.platform,
        postType: postTypeOf(variant),
      });
      if (plan.action !== 'original') {
        throw new ApiError(
          422,
          'preparation_required',
          preparationMessage(account.platform, plan.reasons),
        );
      }
      return stored;
    });
    // `updatedAt` stays: it is part of the waiting job's identity.
    await tx.update(postVariants).set({ media }).where(eq(postVariants.id, variant.id));
  });
}

// ---------------------------------------------------------------------------
// Queueing
// ---------------------------------------------------------------------------

const SENT_STATUSES = ['published', 'partially_published', 'publishing', 'processing'] as const;

/**
 * Queues one job per account variant.
 *
 * The idempotency key is `${variantId}:${variant.updatedAt}`, so a double click
 * inserts nothing new. A post whose jobs already failed or were cancelled is
 * re-armed with a fresh key instead of being stuck behind the old one.
 */
export async function enqueuePublish(input: {
  workspaceId: string;
  postId: string;
  scheduledAt?: Date | null;
}): Promise<void> {
  const post = await loadPostRow(input.workspaceId, input.postId);
  if ((SENT_STATUSES as readonly string[]).includes(post.status)) {
    throw badRequest('This post has already been sent.');
  }

  const variants = (await loadVariants(input.postId)).filter(
    (variant) => variant.socialAccountId !== null,
  );
  if (variants.length === 0) {
    throw badRequest('Pick at least one account before publishing.');
  }

  const scheduledAt = input.scheduledAt !== undefined ? input.scheduledAt : post.scheduledAt;
  const runAt = scheduledAt ?? new Date();

  await db.transaction(async (tx) => {
    const now = new Date();

    await tx
      .insert(publishJobs)
      .values(
        variants.map((variant) => ({
          workspaceId: input.workspaceId,
          postId: input.postId,
          variantId: variant.id,
          socialAccountId: variant.socialAccountId!,
          idempotencyKey: jobIdempotencyKey(variant.id, variant.updatedAt),
          status: 'queued' as const,
          attempts: 0,
          maxAttempts: DEFAULT_MAX_ATTEMPTS,
          nextRunAt: runAt,
        })),
      )
      .onConflictDoNothing({ target: publishJobs.idempotencyKey });

    // A job that already ran and failed (or was cancelled) is re-armed with a new
    // identity, otherwise "Publish" after a failure would silently do nothing.
    const existing = await tx
      .select()
      .from(publishJobs)
      .where(
        and(
          eq(publishJobs.postId, input.postId),
          inArray(
            publishJobs.variantId,
            variants.map((variant) => variant.id),
          ),
        ),
      );

    for (const job of existing) {
      if (job.status !== 'failed' && job.status !== 'cancelled') continue;
      await tx
        .update(publishJobs)
        .set({
          status: 'queued',
          attempts: 0,
          nextRunAt: runAt,
          idempotencyKey: retryIdempotencyKey(job.idempotencyKey, String(now.getTime())),
          lastErrorCode: null,
          lastErrorMessage: null,
          updatedAt: now,
        })
        .where(eq(publishJobs.id, job.id));
    }

    // Never drag a variant that already published back into the queue.
    await tx
      .update(postVariants)
      .set({ status: 'queued' })
      .where(
        and(
          eq(postVariants.postId, input.postId),
          isNotNull(postVariants.socialAccountId),
          sql`${postVariants.status} not in ('published', 'publishing', 'processing')`,
        ),
      );

    const statuses = await tx
      .select({ status: postVariants.status, accountId: postVariants.socialAccountId })
      .from(postVariants)
      .where(eq(postVariants.postId, input.postId));
    const accountStatuses = statuses
      .filter((row) => row.accountId !== null)
      .map((row) => row.status);

    await tx
      .update(posts)
      .set({
        status: derivePostStatus(accountStatuses.length > 0 ? accountStatuses : []),
        scheduledAt,
        updatedAt: now,
      })
      .where(eq(posts.id, input.postId));
  });
}

// ---------------------------------------------------------------------------
// Running jobs
// ---------------------------------------------------------------------------

interface ClaimedJob {
  id: string;
  variant_id: string;
  social_account_id: string;
  post_id: string;
  workspace_id: string;
  attempts: number;
  max_attempts: number;
  next_run_at: string | Date | null;
  platform: string;
}

/** What a claim returns. Both claims share it, so every log line knows its platform. */
const CLAIMED_COLUMNS = sql`
  id, variant_id, social_account_id, post_id, workspace_id, attempts, max_attempts, next_run_at,
  (select platform from social_accounts where id = publish_jobs.social_account_id) as platform
`;

/** Jobs this process is working on right now, by id, with the moment each began. */
const activeJobs = new Map<string, number>();

export function activeJobCount(): number {
  return activeJobs.size;
}

/** The fields every `publish.*` line carries. Never a token, a caption or a media link. */
function jobFields(
  job: ClaimedJob,
  jobStatus: string,
  extra: Record<string, unknown> & { nextRunAt?: Date | null } = {},
): Record<string, unknown> {
  const now = Date.now();
  const nextRunAt = extra.nextRunAt === undefined ? job.next_run_at : extra.nextRunAt;
  return {
    jobId: job.id,
    postId: job.post_id,
    variantId: job.variant_id,
    platform: job.platform,
    attempt: job.attempts,
    maxAttempts: job.max_attempts,
    elapsedMs: now - (activeJobs.get(job.id) ?? now),
    now: new Date(now).toISOString(),
    ...extra,
    jobStatus,
    nextRunAt: nextRunAt === null ? null : new Date(nextRunAt).toISOString(),
  };
}

/** What a provider answered, in log form. */
function responseFields(result: AdapterResult, providerRef: string | null) {
  return {
    state: result.state,
    providerRef,
    errorCode: result.errorCode ?? null,
    reason: result.errorMessage ? redact(result.errorMessage) : null,
  };
}

class DeadlineError extends Error {}

/** Stops waiting for `work` after `ms`. The work itself cannot be stopped. */
async function withDeadline<T>(work: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new DeadlineError(message)), ms);
  });
  try {
    return await Promise.race([work, expired]);
  } finally {
    clearTimeout(timer);
  }
}

function rowsOf<T>(result: unknown): T[] {
  const maybe = result as { rows?: unknown };
  if (maybe && Array.isArray(maybe.rows)) return maybe.rows as T[];
  return Array.isArray(result) ? (result as T[]) : [];
}

async function openAttempt(jobId: string, attemptNo: number): Promise<string | null> {
  try {
    const rows = await db
      .insert(publishAttempts)
      .values({ jobId, attemptNo, startedAt: new Date() })
      .returning({ id: publishAttempts.id });
    return rows[0]?.id ?? null;
  } catch (error) {
    console.error('[publish] could not open attempt row', {
      message: error instanceof Error ? scrub(error.message) : 'unknown error',
    });
    return null;
  }
}

async function finishAttempt(input: {
  attemptId: string | null;
  outcome: 'succeeded' | 'failed' | 'needs_review' | 'unknown';
  errorCode?: string | null;
  errorMessage?: string | null;
  providerRef?: string | null;
}): Promise<void> {
  if (!input.attemptId) return;
  try {
    await db
      .update(publishAttempts)
      .set({
        finishedAt: new Date(),
        outcome: input.outcome,
        errorCode: input.errorCode ?? null,
        errorMessage: input.errorMessage ?? null,
        providerRef: input.providerRef ?? null,
      })
      .where(eq(publishAttempts.id, input.attemptId));
  } catch (error) {
    console.error('[publish] could not close attempt row', {
      message: error instanceof Error ? scrub(error.message) : 'unknown error',
    });
  }
}

async function updateVariant(
  variantId: string,
  patch: Partial<typeof postVariants.$inferInsert>,
): Promise<void> {
  await db
    .update(postVariants)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(postVariants.id, variantId));
}

async function updateJob(
  jobId: string,
  patch: Partial<typeof publishJobs.$inferInsert>,
): Promise<void> {
  await db
    .update(publishJobs)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(publishJobs.id, jobId));
}

/**
 * The variant's options as the adapters read them. The composer keeps TikTok's
 * settings in a group of their own, under TikTok's names.
 */
export function adapterOptions(variant: Pick<VariantRow, 'options'>): Record<string, unknown> {
  const { tiktok, ...options } = (variant.options as Record<string, unknown> | null) ?? {};
  if (!tiktok || typeof tiktok !== 'object') return options;
  const settings = tiktok as Record<string, unknown>;
  return {
    ...options,
    ...settings,
    brandContent: settings.brandContentToggle ?? settings.brandContent,
    brandOrganic: settings.brandOrganicToggle ?? settings.brandOrganic,
  };
}

function adapterLogger(log: JobLogger, context: Record<string, unknown>): PublishLogger {
  return {
    info: (message, extra) => log.info(message, { ...context, ...extra }),
    warn: (message, extra) => log.warn(message, { ...context, ...extra }),
  };
}

interface JobEnd {
  attemptId?: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  providerRef?: string | null;
}

/** Ends a job for good as failed: the variant, the job, the attempt and the log say why. */
async function failJob(job: ClaimedJob, log: JobLogger, end: JobEnd): Promise<void> {
  const { errorCode, errorMessage } = end;
  await updateVariant(job.variant_id, { status: 'failed', errorCode, errorMessage });
  await updateJob(job.id, {
    status: 'failed',
    nextRunAt: null,
    lastErrorCode: errorCode,
    lastErrorMessage: errorMessage,
  });
  await finishAttempt({ attemptId: end.attemptId ?? null, outcome: 'failed', ...end });
  await releaseMedia(job.id, log, job.variant_id);
  log.warn(
    'publish.job_failed',
    jobFields(job, 'failed', {
      nextRunAt: null,
      willRetry: false,
      errorCode,
      reason: errorMessage ? redact(errorMessage) : null,
    }),
  );
}

/** Hands a job whose outcome nobody knows to a person. It is never retried by itself. */
async function sendToReview(job: ClaimedJob, log: JobLogger, end: JobEnd): Promise<void> {
  const { errorCode, errorMessage } = end;
  await updateVariant(job.variant_id, { status: 'needs_review', errorCode, errorMessage });
  await updateJob(job.id, {
    status: 'needs_review',
    nextRunAt: null,
    lastErrorCode: errorCode,
    lastErrorMessage: errorMessage,
  });
  await finishAttempt({ attemptId: end.attemptId ?? null, outcome: 'needs_review', ...end });
  log.warn(
    'publish.job_failed',
    jobFields(job, 'needs_review', {
      nextRunAt: null,
      willRetry: false,
      errorCode,
      reason: errorMessage ? redact(errorMessage) : null,
    }),
  );
}

const UNKNOWN_OUTCOME_MESSAGE =
  'Kinsopa could not confirm this post. Check the account before publishing it again.';

/**
 * Processes one claimed job. Every path writes an attempt row and a variant
 * status. It only throws when the database does; `sent` then tells the caller whether
 * the provider may have the post.
 */
async function processJob(
  job: ClaimedJob,
  log: JobLogger,
  sent: { value: boolean },
): Promise<void> {
  log.info('publish.job_started', jobFields(job, 'running'));
  const variantRows = await db
    .select()
    .from(postVariants)
    .where(eq(postVariants.id, job.variant_id))
    .limit(1);
  const variant = variantRows[0];
  if (!variant) {
    await updateJob(job.id, { status: 'cancelled', nextRunAt: null });
    await releaseMedia(job.id, log, job.variant_id);
    log.info(
      'publish.job_skipped',
      jobFields(job, 'cancelled', { nextRunAt: null, reason: 'destination removed' }),
    );
    return;
  }
  if (variant.status === 'published') {
    await updateJob(job.id, { status: 'succeeded', nextRunAt: null });
    await releaseMedia(job.id, log, job.variant_id);
    log.info(
      'publish.job_skipped',
      jobFields(job, 'succeeded', { nextRunAt: null, reason: 'already published' }),
    );
    return;
  }

  const accountRows = await db
    .select()
    .from(socialAccounts)
    .where(eq(socialAccounts.id, job.social_account_id))
    .limit(1);
  const account = accountRows[0];
  if (!account) {
    await failJob(job, log, {
      errorCode: 'account_missing',
      errorMessage: 'This account is no longer connected.',
    });
    return;
  }

  const adapter = adapterFor(account.platform);
  const attemptId = await openAttempt(job.id, job.attempts);

  if (!adapter) {
    await failJob(job, log, {
      attemptId,
      errorCode: 'platform_unavailable',
      errorMessage: `${account.platform} cannot be published through Kinsopa yet.`,
    });
    return;
  }

  const context = { jobId: job.id, variantId: job.variant_id, platform: account.platform };
  let result: AdapterResult;
  let providerRef: string | null = null;
  let mediaCleanup: (() => Promise<void>) | null = null;

  try {
    await updateVariant(job.variant_id, { status: 'publishing' });
    // The post says so too, so the list agrees and it can no longer be edited or sent again.
    await refreshPostStatus(job.post_id);

    const access = await accessTokenFor(job.social_account_id);
    const postType = postTypeOf(variant);
    const prepared = await withDeadline(
      prepareMedia({
        workspaceId: job.workspace_id,
        platform: account.platform,
        postType,
        items: mediaItemsOf(variant),
      }),
      JOB_DEADLINES_MS.prepare,
      'The stored media could not be read in time.',
    );
    mediaCleanup = prepared.cleanup;
    const media = prepared.media;

    const ctx: PublishContext = {
      account: {
        id: account.id,
        platform: account.platform,
        externalId: account.externalId,
        displayName: account.displayName,
      },
      token: access.token,
      bundle: access.bundle,
      postType,
      caption: composeCaption(variant.body, variant.hashtags),
      hashtags: variant.hashtags,
      media,
      options: adapterOptions(variant),
      lastErrorCode: variant.errorCode,
      log: adapterLogger(log, context),
    };

    log.info('publish.adapter_started', jobFields(job, 'running', { postType, files: media.length }));
    sent.value = true;
    result = await withDeadline(
      adapter.publish(ctx),
      JOB_DEADLINES_MS.publish,
      'The platform did not finish in time.',
    );
    providerRef = result.providerRef ?? result.containerId ?? null;
    log.info(
      'publish.adapter_response',
      jobFields(job, 'running', responseFields(result, providerRef)),
    );
  } catch (error) {
    if (error instanceof ReconnectNeededError) {
      await failJob(job, log, {
        attemptId,
        errorCode: 'reconnect_needed',
        errorMessage: error.message,
      });
      return;
    }
    if (error instanceof DeadlineError && sent.value) {
      // The call may still go through: trying again could post twice.
      await sendToReview(job, log, {
        attemptId,
        errorCode: 'outcome_unknown',
        errorMessage: UNKNOWN_OUTCOME_MESSAGE,
      });
      return;
    }

    const message = scrub(
      error instanceof Error ? error.message : 'Something went wrong while publishing.',
    );
    const refused = error instanceof ApiError && error.statusCode < 500;
    result = {
      state: 'failed',
      errorCode: error instanceof ApiError ? error.code : 'internal_error',
      errorMessage: message,
      // Storage that did not answer before anything was sent is worth another try.
      retryable: !sent.value && !refused,
    };
  } finally {
    // The local copies made for byte uploads live only for this attempt.
    if (mediaCleanup) await mediaCleanup().catch(() => undefined);
  }

  const errorCode = result.errorCode ?? null;
  const errorMessage = result.errorMessage ?? null;

  if (result.state === 'published') {
    await updateVariant(job.variant_id, {
      status: 'published',
      remoteUrl: result.remoteUrl ?? null,
      remoteContainerId: result.containerId ?? null,
      errorCode: null,
      errorMessage: null,
    });
    await updateJob(job.id, {
      status: 'succeeded',
      nextRunAt: null,
      lastErrorCode: null,
      lastErrorMessage: null,
    });
    await finishAttempt({ attemptId, outcome: 'succeeded', providerRef });
    // The provider has the post: nothing needs the temporary media any more.
    await releaseMedia(job.id, log, job.variant_id);
    log.info('publish.job_completed', jobFields(job, 'succeeded', { nextRunAt: null, providerRef }));
    return;
  }

  if (result.state === 'processing') {
    // The provider accepted something but has not confirmed it: poll it. It is
    // never retried from scratch, which is what would double-post.
    await updateVariant(job.variant_id, {
      status: 'processing',
      remoteContainerId: result.containerId ?? null,
      errorCode,
      errorMessage,
    });
    const nextRunAt = new Date(Date.now() + POLL_DELAY_SECONDS * 1000);
    await updateJob(job.id, {
      status: 'running',
      nextRunAt,
      lastErrorCode: errorCode,
      lastErrorMessage: errorMessage,
    });
    await finishAttempt({
      attemptId,
      outcome: 'unknown',
      errorCode: errorCode ?? 'outcome_unknown',
      errorMessage,
      providerRef,
    });
    log.info('publish.job_processing', jobFields(job, 'running', { nextRunAt, providerRef, errorCode }));
    return;
  }

  // Failed. Retry only when the adapter said it is worth it and attempts remain.
  const retryable = Boolean(result.retryable) && job.attempts < job.max_attempts;
  if (errorCode && RECONNECT_CODES.has(errorCode)) {
    await markReconnectNeeded(account.id);
  }

  if (retryable) {
    const nextRunAt = new Date(Date.now() + backoffMsFor(job.attempts - 1));
    await updateVariant(job.variant_id, {
      status: 'queued',
      errorCode,
      errorMessage,
    });
    await updateJob(job.id, {
      status: 'queued',
      nextRunAt,
      lastErrorCode: errorCode,
      lastErrorMessage: errorMessage,
    });
    await finishAttempt({ attemptId, outcome: 'failed', errorCode, errorMessage, providerRef });
    log.warn(
      'publish.job_failed',
      jobFields(job, 'queued', {
        nextRunAt,
        willRetry: true,
        errorCode,
        reason: errorMessage ? redact(errorMessage) : null,
      }),
    );
    return;
  }

  await failJob(job, log, { attemptId, errorCode, errorMessage, providerRef });
}

/**
 * Takes the due job that has waited longest. One at a time: a job claimed in advance would
 * be stuck as "running" if the process died before reaching it.
 */
async function claimDueJob(): Promise<ClaimedJob | null> {
  const claimed = await db.execute(sql`
    update publish_jobs
       set status = 'running', attempts = publish_jobs.attempts + 1, updated_at = now()
     where id = (
       select id from publish_jobs
        where status = 'queued' and coalesce(next_run_at, now()) <= now()
        order by coalesce(next_run_at, now()) asc
        limit 1
        for update skip locked
     )
    returning ${CLAIMED_COLUMNS}
  `);
  return rowsOf<ClaimedJob>(claimed)[0] ?? null;
}

/** Settles a job whose bookkeeping failed, without claiming more than is known. */
async function settleCrashedJob(job: ClaimedJob, log: JobLogger, sent: boolean): Promise<void> {
  const [variant] = await db
    .select({ status: postVariants.status })
    .from(postVariants)
    .where(eq(postVariants.id, job.variant_id));
  if (variant?.status === 'published') {
    await updateJob(job.id, { status: 'succeeded', nextRunAt: null });
  } else if (variant?.status === 'processing') {
    // Polling finds it: the job is still "running".
  } else if (sent) {
    await sendToReview(job, log, {
      errorCode: 'outcome_unknown',
      errorMessage: UNKNOWN_OUTCOME_MESSAGE,
    });
  } else {
    await failJob(job, log, {
      errorCode: 'internal_error',
      errorMessage: 'Something went wrong while publishing.',
    });
  }
}

/**
 * Runs up to `limit` due jobs one at a time. One job's failure never stops the others, and
 * the post status is recomputed after each of them. `stopping` ends it between two jobs.
 */
export async function runDueJobs(
  limit: number,
  log: JobLogger = silentLogger,
  stopping: () => boolean = () => false,
): Promise<number> {
  let count = 0;
  while (count < Math.max(1, limit) && !stopping()) {
    const job = await claimDueJob();
    if (!job) break;
    count += 1;
    activeJobs.set(job.id, Date.now());
    const sent = { value: false };
    try {
      log.info('publish.job_claimed', jobFields(job, 'running'));
      await processJob(job, log, sent);
    } catch (error) {
      log.error('publish job crashed', {
        ...jobFields(job, 'running'),
        reason: error instanceof Error ? redact(error.message).slice(0, 300) : 'unknown error',
      });
      // If this fails too, the review of stalled jobs picks the job up.
      await settleCrashedJob(job, log, sent.value).catch(() => undefined);
    } finally {
      activeJobs.delete(job.id);
    }
    try {
      await refreshPostStatus(job.post_id);
    } catch (error) {
      log.error('post status refresh failed', {
        postId: job.post_id,
        message: error instanceof Error ? scrub(error.message) : 'unknown error',
      });
    }
  }

  return count;
}

/**
 * Settles jobs whose process died in the middle of them. One that had not begun (its
 * destination is still "queued", and becomes "publishing" before anything is sent) goes
 * back into the queue. For any other, what the provider received is unknown, so it goes to
 * a person and is never retried automatically — but without this it would read
 * "Publishing" and keep its files forever.
 */
export async function reviewStalledJobs(log: JobLogger = silentLogger): Promise<number> {
  const message =
    'Kinsopa was interrupted while publishing this. Check the account before publishing it again.';
  const stalled = rowsOf<{ id: string; variant_id: string; post_id: string; requeued: boolean }>(
    await db.execute(sql`
      update publish_jobs j
         set status = (case when v.status = 'queued' then 'queued' else 'needs_review' end)
                        ::publish_job_status,
             next_run_at = case when v.status = 'queued' then now() end,
             last_error_code = case when v.status = 'queued' then j.last_error_code else 'interrupted' end,
             last_error_message = case when v.status = 'queued' then j.last_error_message else ${message} end,
             updated_at = now()
        from post_variants v
       where v.id = j.variant_id
         and j.status = 'running' and v.status <> 'processing'
         and j.updated_at < now() - make_interval(mins => ${STALLED_JOB_MINUTES})
      returning j.id, j.variant_id, j.post_id, v.status = 'queued' as requeued
    `),
  );
  for (const job of stalled) {
    const fields = { jobId: job.id, postId: job.post_id, variantId: job.variant_id };
    if (job.requeued) {
      log.warn('publish.job_requeued', { ...fields, reason: 'interrupted before it began' });
      continue;
    }
    await updateVariant(job.variant_id, {
      status: 'needs_review',
      errorCode: 'interrupted',
      errorMessage: message,
    });
    await refreshPostStatus(job.post_id);
    log.warn('publish.job_failed', {
      ...fields,
      jobStatus: 'needs_review',
      willRetry: false,
      errorCode: 'interrupted',
      reason: message,
    });
  }
  return stalled.length;
}

/**
 * Polls the jobs whose provider has not confirmed an outcome yet. This is what
 * resolves a publish whose response we never read — without ever re-posting.
 */
export async function pollProcessingJobs(
  limit: number,
  log: JobLogger = silentLogger,
): Promise<number> {
  const claimed = await db.execute(sql`
    update publish_jobs
       set next_run_at = now() + (${POLL_DELAY_SECONDS} * interval '1 second'), updated_at = now()
     where id in (
       select j.id
         from publish_jobs j
         join post_variants v on v.id = j.variant_id
        where j.status = 'running' and v.status = 'processing'
          and coalesce(j.next_run_at, now()) <= now()
        order by coalesce(j.next_run_at, now()) asc
        limit ${Math.max(1, limit)}
        for update of j skip locked
     )
    returning ${CLAIMED_COLUMNS}
  `);

  const jobs = rowsOf<ClaimedJob>(claimed);
  for (const job of jobs) {
    activeJobs.set(job.id, Date.now());
    try {
      await pollJob(job, log);
    } catch (error) {
      log.error('poll job crashed', {
        ...jobFields(job, 'running'),
        reason: error instanceof Error ? redact(error.message).slice(0, 300) : 'unknown error',
      });
    } finally {
      activeJobs.delete(job.id);
    }
    try {
      await refreshPostStatus(job.post_id);
    } catch (error) {
      log.error('post status refresh failed', {
        postId: job.post_id,
        message: error instanceof Error ? scrub(error.message) : 'unknown error',
      });
    }
  }

  return jobs.length;
}

async function pollJob(job: ClaimedJob, log: JobLogger): Promise<void> {
  const variantRows = await db
    .select()
    .from(postVariants)
    .where(eq(postVariants.id, job.variant_id))
    .limit(1);
  const variant = variantRows[0];
  if (!variant || variant.status !== 'processing') return;

  const containerId = variant.remoteContainerId;
  const context = { jobId: job.id, variantId: job.variant_id };

  // A processing post nobody can confirm within half an hour is a person's job,
  // not the queue's: it may be live, so it must never be retried automatically.
  if (Date.now() - variant.updatedAt.getTime() > PROCESSING_MAX_AGE_MS) {
    await sendToReview(job, log, {
      attemptId: await openAttempt(job.id, job.attempts),
      errorCode: 'needs_review',
      errorMessage: UNKNOWN_OUTCOME_MESSAGE,
      providerRef: containerId,
    });
    return;
  }

  const accountRows = await db
    .select()
    .from(socialAccounts)
    .where(eq(socialAccounts.id, job.social_account_id))
    .limit(1);
  const account = accountRows[0];
  if (!account) {
    await failJob(job, log, {
      errorCode: 'account_missing',
      errorMessage: 'This account is no longer connected.',
    });
    return;
  }

  const adapter = adapterFor(account.platform);
  if (!adapter?.checkStatus) {
    await updateJob(job.id, { nextRunAt: null });
    return;
  }
  if (!containerId) {
    await sendToReview(job, log, {
      errorCode: 'needs_review',
      errorMessage: UNKNOWN_OUTCOME_MESSAGE,
    });
    return;
  }

  let result: AdapterResult;
  try {
    const access = await accessTokenFor(job.social_account_id);
    const ctx: PublishContext = {
      account: {
        id: account.id,
        platform: account.platform,
        externalId: account.externalId,
        displayName: account.displayName,
      },
      token: access.token,
      bundle: access.bundle,
      postType: postTypeOf(variant),
      caption: composeCaption(variant.body, variant.hashtags),
      hashtags: variant.hashtags,
      // Checking a status never needs the file itself.
      media: [],
      options: adapterOptions(variant),
      lastErrorCode: variant.errorCode,
      log: adapterLogger(log, context),
    };
    result = await adapter.checkStatus(ctx, containerId);
  } catch (error) {
    if (error instanceof ReconnectNeededError) {
      await failJob(job, log, { errorCode: 'reconnect_needed', errorMessage: error.message });
      return;
    }
    log.warn('poll failed', {
      ...jobFields(job, 'running'),
      reason: error instanceof Error ? redact(error.message) : 'unknown error',
    });
    return;
  }
  log.info(
    'publish.adapter_response',
    jobFields(job, 'running', {
      check: true,
      ...responseFields(result, result.providerRef ?? containerId),
    }),
  );

  const attemptId = await openAttempt(job.id, job.attempts);

  if (result.state === 'published') {
    await updateVariant(job.variant_id, {
      status: 'published',
      remoteUrl: result.remoteUrl ?? variant.remoteUrl,
      errorCode: null,
      errorMessage: null,
    });
    await updateJob(job.id, {
      status: 'succeeded',
      nextRunAt: null,
      lastErrorCode: null,
      lastErrorMessage: null,
    });
    await finishAttempt({
      attemptId,
      outcome: 'succeeded',
      providerRef: result.providerRef ?? containerId,
    });
    await releaseMedia(job.id, log, job.variant_id);
    log.info(
      'publish.job_completed',
      jobFields(job, 'succeeded', { nextRunAt: null, providerRef: result.providerRef ?? containerId }),
    );
    return;
  }

  if (result.state === 'processing') {
    // Without touching `updatedAt`: it is when the wait began, and the deadline above
    // is measured from it.
    await db
      .update(postVariants)
      .set({
        errorCode: result.errorCode ?? null,
        errorMessage: result.errorMessage ?? null,
        updatedAt: variant.updatedAt,
      })
      .where(eq(postVariants.id, job.variant_id));
    await finishAttempt({
      attemptId,
      outcome: 'unknown',
      errorCode: result.errorCode ?? 'processing',
      errorMessage: result.errorMessage ?? null,
      providerRef: containerId,
    });
    log.info('publish.job_processing', jobFields(job, 'running', { providerRef: containerId }));
    return;
  }

  await failJob(job, log, {
    attemptId,
    errorCode: result.errorCode ?? null,
    errorMessage: result.errorMessage ?? null,
    providerRef: containerId,
  });
}

// ---------------------------------------------------------------------------
// Retry and cancel
// ---------------------------------------------------------------------------

/** Re-queues failed variants with a fresh job identity and a reset attempt count. */
export async function retryTargets(input: {
  workspaceId: string;
  postId: string;
  variantIds?: string[];
}): Promise<void> {
  await loadPostRow(input.workspaceId, input.postId);
  const variants = (await loadVariants(input.postId)).filter(
    (variant) =>
      variant.socialAccountId !== null &&
      (input.variantIds && input.variantIds.length > 0
        ? input.variantIds.includes(variant.id)
        : true) &&
      (variant.status === 'failed' || variant.status === 'needs_review'),
  );

  if (variants.length === 0) {
    throw badRequest('Only failed posts can be retried.');
  }

  await db.transaction(async (tx) => {
    const now = new Date();
    const nonce = String(now.getTime());
    await lockAssets(
      tx,
      variants.flatMap((variant) => assetIdsOf(variant.media)),
    );

    for (const variant of variants) {
      const jobs = await tx
        .select()
        .from(publishJobs)
        .where(eq(publishJobs.variantId, variant.id))
        .orderBy(desc(publishJobs.createdAt))
        .limit(1);
      const job = jobs[0];

      if (job) {
        await tx
          .update(publishJobs)
          .set({
            status: 'queued',
            attempts: 0,
            nextRunAt: now,
            idempotencyKey: retryIdempotencyKey(job.idempotencyKey, nonce),
            lastErrorCode: null,
            lastErrorMessage: null,
            updatedAt: now,
          })
          .where(eq(publishJobs.id, job.id));
      } else {
        await tx.insert(publishJobs).values({
          workspaceId: input.workspaceId,
          postId: input.postId,
          variantId: variant.id,
          socialAccountId: variant.socialAccountId!,
          idempotencyKey: retryIdempotencyKey(
            jobIdempotencyKey(variant.id, variant.updatedAt),
            nonce,
          ),
          status: 'queued',
          attempts: 0,
          maxAttempts: DEFAULT_MAX_ATTEMPTS,
          nextRunAt: now,
        });
      }

      await tx
        .update(postVariants)
        .set({ status: 'queued', errorCode: null, errorMessage: null, updatedAt: now })
        .where(eq(postVariants.id, variant.id));
    }

    const statuses = await tx
      .select({ status: postVariants.status, accountId: postVariants.socialAccountId })
      .from(postVariants)
      .where(eq(postVariants.postId, input.postId));
    const accountStatuses = statuses
      .filter((row) => row.accountId !== null)
      .map((row) => row.status);

    await tx
      .update(posts)
      .set({
        status: derivePostStatus(accountStatuses.length > 0 ? accountStatuses : []),
        updatedAt: now,
      })
      .where(eq(posts.id, input.postId));
  });
}

/** Cancels the jobs that have not started and puts the post back to draft. */
export async function cancelPost(input: { workspaceId: string; postId: string }): Promise<void> {
  await loadPostRow(input.workspaceId, input.postId);

  const cancelled = await db.transaction(async (tx) => {
    const now = new Date();

    const jobs = await tx
      .update(publishJobs)
      .set({ status: 'cancelled', nextRunAt: null, updatedAt: now })
      .where(and(eq(publishJobs.postId, input.postId), eq(publishJobs.status, 'queued')))
      .returning({ id: publishJobs.id });

    await tx
      .update(postVariants)
      .set({ status: 'draft', updatedAt: now })
      .where(
        and(
          eq(postVariants.postId, input.postId),
          isNotNull(postVariants.socialAccountId),
          eq(postVariants.status, 'queued'),
        ),
      );

    const statuses = await tx
      .select({ status: postVariants.status, accountId: postVariants.socialAccountId })
      .from(postVariants)
      .where(eq(postVariants.postId, input.postId));
    const accountStatuses = statuses
      .filter((row) => row.accountId !== null)
      .map((row) => row.status);

    await tx
      .update(posts)
      .set({
        status: derivePostStatus(accountStatuses.length > 0 ? accountStatuses : []),
        scheduledAt: null,
        updatedAt: now,
      })
      .where(eq(posts.id, input.postId));

    return jobs;
  });

  // A cancelled destination will never download its media: let it go.
  for (const job of cancelled) {
    await releaseMedia(job.id, silentLogger);
  }
}
