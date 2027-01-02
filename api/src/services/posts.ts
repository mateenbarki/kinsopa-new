import { and, desc, eq, ilike, inArray, isNull, lt, or, sql, type SQL } from 'drizzle-orm';
import {
  isPostTypeKey,
  planMedia,
  type PlatformKey,
} from '@kinsopa/shared';
import type {
  LocalMediaNote,
  MediaItem,
  PostDTO,
  PostMediaDTO,
  PostType,
  PostVariantDTO,
  PublishTargetInput,
} from '@kinsopa/shared';
import { db } from '../db/client.js';
import { mediaAssets, postVariants, posts, publishJobs, socialAccounts } from '../db/schema.js';
import { badRequest, notFound } from '../lib/errors.js';
import { mediaPublicUrl } from '../media/sign.js';
import { mediaFactsFor } from './media.js';
import { assetIdsOf, lockAssets, releaseAssets } from '../publish/asset-retention.js';

const PUBLISHED_STATUSES = ['published', 'partially_published'] as const;
const FAILED_STATUSES = ['failed', 'needs_review'] as const;
const IN_FLIGHT_STATUSES = ['queued', 'publishing', 'processing'] as const;

interface AccountLookup {
  platform: string;
  displayName: string;
  avatarUrl: string | null;
}

/** Where one target stands, in the words the posts page shows. */
function statusDetailFor(row: typeof postVariants.$inferSelect): string | null {
  if (row.status === 'published') return 'Published';
  if (row.status === 'processing') return 'Processing at the platform';
  if (row.status === 'publishing') return 'Publishing';
  if (row.status === 'queued') return 'Queued';
  if (row.status === 'failed') return row.errorMessage ?? 'Failed';
  if (row.status === 'needs_review') return row.errorMessage ?? 'Check this one';
  return null;
}

/**
 * Media is stored as a JSON array of items pointing at stored assets. Preview
 * links are signed per response so they expire and never appear in the database.
 */
function mediaForResponse(value: unknown): PostMediaDTO[] {
  const items = Array.isArray(value) ? (value as PostMediaDTO[]) : [];
  return items.map((item) => {
    if (!item?.assetId) return item;
    try {
      return { ...item, previewUrl: mediaPublicUrl({ assetId: item.assetId, variant: 'original' }) };
    } catch {
      // A server without a signing key still lists the post; it just has no preview.
      return { ...item, previewUrl: null };
    }
  });
}

function toVariantDTO(
  row: typeof postVariants.$inferSelect,
  accounts: Map<string, AccountLookup>,
  attempts: Map<string, number>,
  unprepared: Set<string>,
): PostVariantDTO {
  const account = row.socialAccountId ? accounts.get(row.socialAccountId) : undefined;
  return {
    id: row.id,
    socialAccountId: row.socialAccountId,
    platform: account?.platform ?? null,
    accountName: account?.displayName ?? null,
    avatarUrl: account?.avatarUrl ?? null,
    isOriginal: row.isOriginal,
    customized: row.customized,
    body: row.body,
    hashtags: row.hashtags,
    linkUrl: row.linkUrl,
    altText: row.altText,
    media: mediaForResponse(row.media),
    options: (row.options as Record<string, unknown> | null) ?? {},
    status: row.status,
    remoteUrl: row.remoteUrl,
    errorCode: row.errorCode,
    errorMessage: row.errorMessage,
    statusDetail: statusDetailFor(row),
    attempts: attempts.get(row.id) ?? 0,
    needsPreparation: unprepared.has(row.id),
  };
}

function postTypeOfRow(row: typeof posts.$inferSelect, variants: (typeof postVariants.$inferSelect)[]): PostType {
  const original = variants.find((variant) => variant.isOriginal) ?? variants[0];
  const value = (original?.options as Record<string, unknown> | undefined)?.postType;
  return value === 'image' || value === 'video' || value === 'story' ? value : 'text';
}

function localMediaOfRow(variants: (typeof postVariants.$inferSelect)[]): LocalMediaNote[] {
  const original = variants.find((variant) => variant.isOriginal);
  const notes = (original?.options as Record<string, unknown> | undefined)?.localMedia;
  return Array.isArray(notes) ? (notes as LocalMediaNote[]) : [];
}

function toPostDTO(
  row: typeof posts.$inferSelect,
  variants: (typeof postVariants.$inferSelect)[],
  accounts: Map<string, AccountLookup>,
  attempts: Map<string, number>,
  unprepared: Set<string>,
): PostDTO {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    body: row.body,
    hashtags: row.hashtags,
    postType: postTypeOfRow(row, variants),
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    publishedAt: row.publishedAt?.toISOString() ?? null,
    scheduledAt: row.scheduledAt?.toISOString() ?? null,
    timeZone: row.timeZone,
    variants: variants.map((variant) => toVariantDTO(variant, accounts, attempts, unprepared)),
    localMedia: localMediaOfRow(variants),
  };
}

/** Account labels for the variants in one page of posts. */
async function loadAccountLookup(
  variants: (typeof postVariants.$inferSelect)[],
): Promise<Map<string, AccountLookup>> {
  const ids = [
    ...new Set(
      variants
        .map((variant) => variant.socialAccountId)
        .filter((id): id is string => typeof id === 'string'),
    ),
  ];
  if (ids.length === 0) return new Map();

  const rows = await db
    .select({
      id: socialAccounts.id,
      platform: socialAccounts.platform,
      displayName: socialAccounts.displayName,
      avatarUrl: socialAccounts.avatarUrl,
    })
    .from(socialAccounts)
    .where(inArray(socialAccounts.id, ids));

  return new Map(
    rows.map((row) => [
      row.id,
      { platform: row.platform, displayName: row.displayName, avatarUrl: row.avatarUrl },
    ]),
  );
}

/** How many publish attempts each target has used, for the posts page. */
async function loadAttemptCounts(
  variants: (typeof postVariants.$inferSelect)[],
): Promise<Map<string, number>> {
  const ids = variants.map((variant) => variant.id);
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({ variantId: publishJobs.variantId, attempts: publishJobs.attempts })
    .from(publishJobs)
    .where(inArray(publishJobs.variantId, ids));
  return new Map(rows.map((row) => [row.variantId, row.attempts]));
}

/**
 * The waiting or failed targets whose stored files their platform would refuse: posts
 * from before the browser prepared everything. Judged by what is recorded about the
 * files; publishing itself looks at the files again.
 */
async function loadUnprepared(
  workspaceId: string,
  variants: (typeof postVariants.$inferSelect)[],
  accounts: Map<string, AccountLookup>,
): Promise<Set<string>> {
  const waiting = variants.filter(
    (variant) =>
      variant.status === 'queued' || variant.status === 'failed' || variant.status === 'needs_review',
  );
  const facts = await mediaFactsFor(
    workspaceId,
    waiting.flatMap((variant) => assetIdsOf(variant.media)),
  );
  const needsConversion = (variant: (typeof waiting)[number]): boolean => {
    const platform = accounts.get(variant.socialAccountId ?? '')?.platform as PlatformKey | undefined;
    const postType = (variant.options as Record<string, unknown> | null)?.postType;
    if (!platform || !isPostTypeKey(postType)) return false;
    return (variant.media as MediaItem[]).some((item) => {
      const known = facts.get(item.assetId ?? '');
      if (!known) return false;
      const fit = item.fit ?? null;
      return planMedia({ facts: { ...known, fit }, platform, postType }).action === 'convert';
    });
  };
  return new Set(waiting.filter(needsConversion).map((variant) => variant.id));
}

export interface ListPostsFilters {
  status: 'all' | 'draft' | 'scheduled' | 'published' | 'failed' | 'active';
  platform?: string;
  q?: string;
  limit: number;
  cursor?: string;
}

export async function listPosts(workspaceId: string, filters: ListPostsFilters) {
  const conditions: SQL[] = [eq(posts.workspaceId, workspaceId)];

  if (filters.status === 'draft') {
    conditions.push(eq(posts.status, 'draft'));
    conditions.push(isNull(posts.scheduledAt));
  }
  if (filters.status === 'scheduled') {
    conditions.push(inArray(posts.status, [...IN_FLIGHT_STATUSES]));
    conditions.push(sql`${posts.scheduledAt} is not null`);
  }
  if (filters.status === 'active') {
    // Asked of the destinations: a post with one of them live reads as partially
    // published while the others are still on their way.
    conditions.push(sql`(${posts.scheduledAt} is null or ${posts.scheduledAt} <= now())`);
    conditions.push(
      inArray(
        posts.id,
        db
          .select({ id: postVariants.postId })
          .from(postVariants)
          .where(inArray(postVariants.status, [...IN_FLIGHT_STATUSES])),
      ),
    );
  }
  if (filters.status === 'published') {
    conditions.push(inArray(posts.status, [...PUBLISHED_STATUSES]));
  }
  if (filters.status === 'failed') {
    conditions.push(inArray(posts.status, [...FAILED_STATUSES]));
  }
  if (filters.q) {
    conditions.push(ilike(posts.body, `%${filters.q.replace(/[%_]/g, '\\$&')}%`));
  }
  if (filters.platform) {
    const matchingPosts = db
      .select({ id: postVariants.postId })
      .from(postVariants)
      .innerJoin(socialAccounts, eq(socialAccounts.id, postVariants.socialAccountId))
      .where(
        and(
          eq(socialAccounts.workspaceId, workspaceId),
          eq(socialAccounts.platform, filters.platform as never),
        ),
      );
    conditions.push(inArray(posts.id, matchingPosts));
  }
  if (filters.cursor) {
    const cursorDate = new Date(filters.cursor);
    if (!Number.isNaN(cursorDate.getTime())) {
      conditions.push(lt(posts.createdAt, cursorDate));
    }
  }

  const rows = await db
    .select()
    .from(posts)
    .where(and(...conditions))
    .orderBy(desc(posts.createdAt))
    .limit(filters.limit + 1);

  const hasMore = rows.length > filters.limit;
  const page = hasMore ? rows.slice(0, filters.limit) : rows;

  if (page.length === 0) return { posts: [], nextCursor: null };

  const variants = await db
    .select()
    .from(postVariants)
    .where(inArray(postVariants.postId, page.map((row) => row.id)));

  const grouped = new Map<string, (typeof postVariants.$inferSelect)[]>();
  for (const variant of variants) {
    const list = grouped.get(variant.postId) ?? [];
    list.push(variant);
    grouped.set(variant.postId, list);
  }
  const accounts = await loadAccountLookup(variants);
  const attempts = await loadAttemptCounts(variants);
  const unprepared = await loadUnprepared(workspaceId, variants, accounts);

  return {
    posts: page.map((row) => toPostDTO(row, grouped.get(row.id) ?? [], accounts, attempts, unprepared)),
    nextCursor: hasMore ? page[page.length - 1]!.createdAt.toISOString() : null,
  };
}

export async function getPost(workspaceId: string, postId: string): Promise<PostDTO> {
  const rows = await db
    .select()
    .from(posts)
    .where(and(eq(posts.id, postId), eq(posts.workspaceId, workspaceId)))
    .limit(1);
  const post = rows[0];
  if (!post) throw notFound('Post not found.');

  const variants = await db
    .select()
    .from(postVariants)
    .where(eq(postVariants.postId, post.id));

  const accounts = await loadAccountLookup(variants);
  return toPostDTO(
    post,
    variants,
    accounts,
    await loadAttemptCounts(variants),
    await loadUnprepared(workspaceId, variants, accounts),
  );
}

async function assertAccountsBelongToWorkspace(
  workspaceId: string,
  accountIds: string[],
): Promise<void> {
  if (accountIds.length === 0) return;
  const rows = await db
    .select({ id: socialAccounts.id })
    .from(socialAccounts)
    .where(
      and(eq(socialAccounts.workspaceId, workspaceId), inArray(socialAccounts.id, accountIds)),
    );
  if (rows.length !== new Set(accountIds).size) {
    throw badRequest('One of the selected accounts is not connected to this workspace.');
  }
}

/**
 * Turns the targets the composer sends into the media JSON stored on a variant.
 * Asset ids are resolved against the workspace's own uploads, so a post can never
 * reference someone else's file, and the real metadata is copied from the store
 * rather than trusted from the browser.
 */
async function resolveMediaItems(
  workspaceId: string,
  targets: PublishTargetInput[],
): Promise<Map<string, MediaItem[]>> {
  const assetIds = [
    ...new Set(targets.flatMap((target) => target.media.map((item) => item.assetId))),
  ];
  if (assetIds.length === 0) return new Map();

  const rows = await db
    .select({
      id: mediaAssets.id,
      kind: mediaAssets.kind,
      mime: mediaAssets.mime,
      sizeBytes: mediaAssets.sizeBytes,
      width: mediaAssets.width,
      height: mediaAssets.height,
      durationSec: mediaAssets.durationSec,
      status: mediaAssets.status,
    })
    .from(mediaAssets)
    .where(and(eq(mediaAssets.workspaceId, workspaceId), inArray(mediaAssets.id, assetIds)));

  const byId = new Map(rows.map((row) => [row.id, row]));
  for (const id of assetIds) {
    const asset = byId.get(id);
    if (!asset) throw badRequest('One of the files is not in this workspace.');
    if (asset.status !== 'ready') throw badRequest('One of the files is still uploading.');
  }

  return new Map(
    targets.map((target) => [
      target.socialAccountId,
      target.media.map((item) => {
        const asset = byId.get(item.assetId)!;
        return {
          id: item.assetId,
          assetId: item.assetId,
          kind: asset.kind === 'video' ? ('video' as const) : ('image' as const),
          mimeType: asset.mime,
          sizeBytes: Number(asset.sizeBytes),
          width: asset.width,
          height: asset.height,
          durationSec: asset.durationSec,
          fit: item.fit ?? null,
        };
      }),
    ]),
  );
}

/**
 * Reconciles the account variants of a post with the targets it should have.
 * The Original variant keeps the main caption; account variants follow it unless
 * the user customised them.
 */
async function saveTargets(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  input: {
    workspaceId: string;
    postId: string;
    postType: PostType;
    body: string;
    hashtags: string[];
    targets: PublishTargetInput[];
    localMedia?: LocalMediaNote[];
  },
): Promise<void> {
  await lockAssets(
    tx,
    input.targets.flatMap((target) => target.media.map((item) => item.assetId)),
  );
  const media = await resolveMediaItems(input.workspaceId, input.targets);
  const existing = await tx
    .select()
    .from(postVariants)
    .where(eq(postVariants.postId, input.postId));

  const wanted = new Map(input.targets.map((target) => [target.socialAccountId, target]));
  const existingAccounts = new Map(
    existing
      .filter((variant) => variant.socialAccountId)
      .map((variant) => [variant.socialAccountId as string, variant]),
  );

  const removed = [...existingAccounts.keys()].filter((id) => !wanted.has(id));
  if (removed.length > 0) {
    await tx
      .delete(postVariants)
      .where(
        and(eq(postVariants.postId, input.postId), inArray(postVariants.socialAccountId, removed)),
      );
  }

  for (const [accountId, target] of wanted) {
    const items = media.get(accountId) ?? [];
    const current = existingAccounts.get(accountId);
    const options = {
      ...(current?.options as Record<string, unknown> | undefined),
      ...target.options,
      postType: input.postType,
    };
    if (current) {
      await tx
        .update(postVariants)
        .set({
          body: target.body,
          hashtags: target.hashtags,
          media: items,
          options,
          updatedAt: new Date(),
        })
        .where(eq(postVariants.id, current.id));
    } else {
      await tx.insert(postVariants).values({
        postId: input.postId,
        socialAccountId: accountId,
        isOriginal: false,
        body: target.body,
        hashtags: target.hashtags,
        media: items,
        options,
      });
    }
  }

  // The Original variant carries the main caption and the post type.
  await tx
    .update(postVariants)
    .set({
      body: input.body,
      hashtags: input.hashtags,
      options: sql`coalesce(${postVariants.options}, '{}'::jsonb) || ${JSON.stringify({
        postType: input.postType,
        ...(input.localMedia ? { localMedia: input.localMedia } : {}),
      })}::jsonb`,
      updatedAt: new Date(),
    })
    .where(and(eq(postVariants.postId, input.postId), eq(postVariants.isOriginal, true)));
}

export async function createPost(input: {
  workspaceId: string;
  authorUserId: string;
  body: string;
  hashtags: string[];
  socialAccountIds: string[];
  postType?: PostType;
  targets?: PublishTargetInput[];
  localMedia?: LocalMediaNote[];
  scheduledAt?: Date | null;
  timeZone?: string | null;
}): Promise<PostDTO> {
  const postType = input.postType ?? 'text';
  const targets =
    input.targets ??
    input.socialAccountIds.map((socialAccountId) => ({
      socialAccountId,
      body: input.body,
      hashtags: input.hashtags,
      media: [],
      options: {},
    }));
  await assertAccountsBelongToWorkspace(
    input.workspaceId,
    targets.map((target) => target.socialAccountId),
  );

  const post = await db.transaction(async (tx) => {
    const inserted = await tx
      .insert(posts)
      .values({
        workspaceId: input.workspaceId,
        authorUserId: input.authorUserId,
        body: input.body,
        hashtags: input.hashtags,
        status: 'draft',
        scheduledAt: input.scheduledAt ?? null,
        timeZone: input.timeZone ?? null,
      })
      .returning();
    const row = inserted[0];
    if (!row) throw new Error('Failed to create the post.');

    await tx.insert(postVariants).values({
      postId: row.id,
      socialAccountId: null,
      isOriginal: true,
      body: input.body,
      hashtags: input.hashtags,
      media: [],
      options: { postType, localMedia: input.localMedia ?? [] },
    });

    if (targets.length > 0) {
      await saveTargets(tx, {
        workspaceId: input.workspaceId,
        postId: row.id,
        postType,
        body: input.body,
        hashtags: input.hashtags,
        targets,
      });
    }

    return row;
  });

  return getPost(input.workspaceId, post.id);
}

export async function updatePost(input: {
  workspaceId: string;
  postId: string;
  body?: string;
  hashtags?: string[];
  socialAccountIds?: string[];
  postType?: PostType;
  targets?: PublishTargetInput[];
  localMedia?: LocalMediaNote[];
  scheduledAt?: Date | null;
  timeZone?: string | null;
}): Promise<PostDTO> {
  const existing = await getPost(input.workspaceId, input.postId);
  if (existing.status !== 'draft') {
    throw badRequest('Only drafts can be edited.');
  }
  if (input.socialAccountIds) {
    await assertAccountsBelongToWorkspace(input.workspaceId, input.socialAccountIds);
  }
  if (input.targets) {
    await assertAccountsBelongToWorkspace(
      input.workspaceId,
      input.targets.map((target) => target.socialAccountId),
    );
  }

  const body = input.body ?? existing.body;
  const hashtags = input.hashtags ?? existing.hashtags;
  const postType = input.postType ?? existing.postType;

  await db.transaction(async (tx) => {
    await tx
      .update(posts)
      .set({
        ...(input.body !== undefined ? { body: input.body } : {}),
        ...(input.hashtags !== undefined ? { hashtags: input.hashtags } : {}),
        ...(input.scheduledAt !== undefined ? { scheduledAt: input.scheduledAt } : {}),
        ...(input.timeZone !== undefined ? { timeZone: input.timeZone } : {}),
        updatedAt: new Date(),
      })
      .where(eq(posts.id, input.postId));

    if (input.targets) {
      await saveTargets(tx, {
        workspaceId: input.workspaceId,
        postId: input.postId,
        postType,
        body,
        hashtags,
        targets: input.targets,
        ...(input.localMedia ? { localMedia: input.localMedia } : {}),
      });
      return;
    }

    // Text-only change: account versions that were never customised follow the
    // Original; customised ones keep their own wording.
    await tx
      .update(postVariants)
      .set({
        ...(input.body !== undefined ? { body: input.body } : {}),
        ...(input.hashtags !== undefined ? { hashtags: input.hashtags } : {}),
        ...(input.postType !== undefined
          ? {
              options: sql`coalesce(${postVariants.options}, '{}'::jsonb) || ${JSON.stringify({ postType: input.postType })}::jsonb`,
            }
          : {}),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(postVariants.postId, input.postId),
          or(eq(postVariants.isOriginal, true), eq(postVariants.customized, false))!,
        ),
      );

    if (input.socialAccountIds) {
      const currentAccountIds = existing.variants
        .filter((variant) => !variant.isOriginal && variant.socialAccountId)
        .map((variant) => variant.socialAccountId as string);
      const wanted = new Set(input.socialAccountIds);
      const removed = currentAccountIds.filter((id) => !wanted.has(id));
      const added = [...wanted].filter((id) => !currentAccountIds.includes(id));

      if (removed.length > 0) {
        await tx
          .delete(postVariants)
          .where(
            and(
              eq(postVariants.postId, input.postId),
              inArray(postVariants.socialAccountId, removed),
            ),
          );
      }

      if (added.length > 0) {
        await tx.insert(postVariants).values(
          added.map((accountId) => ({
            postId: input.postId,
            socialAccountId: accountId,
            isOriginal: false,
            body,
            hashtags,
            media: [],
            options: { postType },
          })),
        );
      }
    }
  });

  return getPost(input.workspaceId, input.postId);
}

export async function deletePost(workspaceId: string, postId: string): Promise<void> {
  const variants = await db
    .select({ media: postVariants.media })
    .from(postVariants)
    .where(eq(postVariants.postId, postId));
  const [running] = await db
    .select({ id: publishJobs.id })
    .from(publishJobs)
    .where(and(eq(publishJobs.postId, postId), eq(publishJobs.status, 'running')))
    .limit(1);
  const deleted = await db
    .delete(posts)
    .where(and(eq(posts.id, postId), eq(posts.workspaceId, workspaceId)))
    .returning({ id: posts.id });
  if (deleted.length === 0) throw notFound('Post not found.');

  // A platform may be downloading them at this moment: they are left to the cleanup.
  if (running) return;

  // Its files go with it, unless another post uses them. The post is gone either
  // way: a bucket that does not answer is the sweep's problem, not the user's.
  await releaseAssets(variants.flatMap((variant) => assetIdsOf(variant.media))).catch((error) => {
    console.error('[posts] media release failed', {
      postId,
      message: error instanceof Error ? error.message : 'unknown error',
    });
  });
}

/**
 * "Use again": a new draft with the same text, and the same files while they are
 * still stored. Files are removed once a post is out, so usually they are not.
 */
export async function duplicatePost(input: {
  workspaceId: string;
  postId: string;
  authorUserId: string;
}): Promise<PostDTO> {
  const source = await getPost(input.workspaceId, input.postId);
  const assetIds = source.variants.flatMap((variant) => assetIdsOf(variant.media));
  const stored = new Set(
    assetIds.length === 0
      ? []
      : (
          await db
            .select({ id: mediaAssets.id })
            .from(mediaAssets)
            .where(and(inArray(mediaAssets.id, assetIds), eq(mediaAssets.status, 'ready')))
        ).map((row) => row.id),
  );
  return createPost({
    workspaceId: input.workspaceId,
    authorUserId: input.authorUserId,
    body: source.body,
    hashtags: source.hashtags,
    socialAccountIds: [],
    postType: source.postType,
    targets: source.variants
      .filter((variant) => !variant.isOriginal && variant.socialAccountId)
      .map((variant) => ({
        socialAccountId: variant.socialAccountId as string,
        body: variant.body,
        hashtags: variant.hashtags,
        media: variant.media
          .filter((item) => item.assetId && stored.has(item.assetId))
          .map((item) => ({ assetId: item.assetId as string, fit: item.fit ?? null })),
        options: variant.options,
      })),
  });
}

export async function countPosts(workspaceId: string): Promise<number> {
  const rows = await db
    .select({ value: sql<number>`count(*)::int` })
    .from(posts)
    .where(and(eq(posts.workspaceId, workspaceId), isNull(posts.publishedAt)));
  return Number(rows[0]?.value ?? 0);
}
