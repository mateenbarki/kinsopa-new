import { and, desc, eq, ilike, inArray, isNull, lt, or, sql, type SQL } from 'drizzle-orm';
import type { MediaItem, PostDTO, PostType, PostVariantDTO } from '@kinsopa/shared';
import { db } from '../db/client.js';
import { postVariants, posts, socialAccounts } from '../db/schema.js';
import { badRequest, notFound } from '../lib/errors.js';

const PUBLISHED_STATUSES = ['published', 'partially_published'] as const;
const FAILED_STATUSES = ['failed', 'needs_review'] as const;

interface AccountLookup {
  platform: string;
  displayName: string;
}

function toVariantDTO(
  row: typeof postVariants.$inferSelect,
  accounts: Map<string, AccountLookup>,
): PostVariantDTO {
  const account = row.socialAccountId ? accounts.get(row.socialAccountId) : undefined;
  return {
    id: row.id,
    socialAccountId: row.socialAccountId,
    platform: account?.platform ?? null,
    accountName: account?.displayName ?? null,
    isOriginal: row.isOriginal,
    customized: row.customized,
    body: row.body,
    hashtags: row.hashtags,
    linkUrl: row.linkUrl,
    altText: row.altText,
    media: (row.media as MediaItem[] | null) ?? [],
    options: (row.options as Record<string, unknown> | null) ?? {},
    status: row.status,
    remoteUrl: row.remoteUrl,
    errorCode: row.errorCode,
    errorMessage: row.errorMessage,
  };
}

function toPostDTO(
  row: typeof posts.$inferSelect,
  variants: (typeof postVariants.$inferSelect)[],
  accounts: Map<string, AccountLookup>,
): PostDTO {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    body: row.body,
    hashtags: row.hashtags,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    publishedAt: row.publishedAt?.toISOString() ?? null,
    variants: variants.map((variant) => toVariantDTO(variant, accounts)),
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
    })
    .from(socialAccounts)
    .where(inArray(socialAccounts.id, ids));

  return new Map(rows.map((row) => [row.id, { platform: row.platform, displayName: row.displayName }]));
}

export interface ListPostsFilters {
  status: 'all' | 'draft' | 'published' | 'failed';
  platform?: string;
  q?: string;
  limit: number;
  cursor?: string;
}

export async function listPosts(workspaceId: string, filters: ListPostsFilters) {
  const conditions: SQL[] = [eq(posts.workspaceId, workspaceId)];

  if (filters.status === 'draft') conditions.push(eq(posts.status, 'draft'));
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

  return {
    posts: page.map((row) => toPostDTO(row, grouped.get(row.id) ?? [], accounts)),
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

  return toPostDTO(post, variants, await loadAccountLookup(variants));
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

export async function createPost(input: {
  workspaceId: string;
  authorUserId: string;
  body: string;
  hashtags: string[];
  socialAccountIds: string[];
  postType?: PostType;
}): Promise<PostDTO> {
  await assertAccountsBelongToWorkspace(input.workspaceId, input.socialAccountIds);
  const options = { postType: input.postType ?? 'text' };

  const post = await db.transaction(async (tx) => {
    const inserted = await tx
      .insert(posts)
      .values({
        workspaceId: input.workspaceId,
        authorUserId: input.authorUserId,
        body: input.body,
        hashtags: input.hashtags,
        status: 'draft',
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
      options,
    });

    if (input.socialAccountIds.length > 0) {
      await tx.insert(postVariants).values(
        input.socialAccountIds.map((accountId) => ({
          postId: row.id,
          socialAccountId: accountId,
          isOriginal: false,
          body: input.body,
          hashtags: input.hashtags,
          media: [],
          options,
        })),
      );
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
}): Promise<PostDTO> {
  const existing = await getPost(input.workspaceId, input.postId);
  if (existing.status !== 'draft') {
    throw badRequest('Only drafts can be edited.');
  }
  if (input.socialAccountIds) {
    await assertAccountsBelongToWorkspace(input.workspaceId, input.socialAccountIds);
  }

  // Account versions are reconciled against the chosen accounts; the Original stays.
  const currentAccountIds = existing.variants
    .filter((variant) => !variant.isOriginal && variant.socialAccountId)
    .map((variant) => variant.socialAccountId as string);
  const wanted = input.socialAccountIds ? new Set(input.socialAccountIds) : null;
  const removed = wanted ? currentAccountIds.filter((id) => !wanted.has(id)) : [];
  const added = wanted ? [...wanted].filter((id) => !currentAccountIds.includes(id)) : [];
  const body = input.body ?? existing.body;
  const hashtags = input.hashtags ?? existing.hashtags;

  await db.transaction(async (tx) => {
    await tx
      .update(posts)
      .set({
        ...(input.body !== undefined ? { body: input.body } : {}),
        ...(input.hashtags !== undefined ? { hashtags: input.hashtags } : {}),
        updatedAt: new Date(),
      })
      .where(eq(posts.id, input.postId));

    // Variants that were never customised follow the Original; customised ones keep their text.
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
          options: { postType: input.postType ?? postTypeOf(existing) },
        })),
      );
    }
  });

  return getPost(input.workspaceId, input.postId);
}

/** The type lives on the original variant's options; posts from before it are text. */
function postTypeOf(post: PostDTO): PostType {
  const original = post.variants.find((variant) => variant.isOriginal);
  const value = original?.options?.postType;
  return value === 'image' || value === 'video' || value === 'story' ? value : 'text';
}

export async function deletePost(workspaceId: string, postId: string): Promise<void> {
  const deleted = await db
    .delete(posts)
    .where(and(eq(posts.id, postId), eq(posts.workspaceId, workspaceId)))
    .returning({ id: posts.id });
  if (deleted.length === 0) throw notFound('Post not found.');
}

/** "Use again": a new draft with the same text. Media is never copied. */
export async function duplicatePost(input: {
  workspaceId: string;
  postId: string;
  authorUserId: string;
}): Promise<PostDTO> {
  const source = await getPost(input.workspaceId, input.postId);
  return createPost({
    workspaceId: input.workspaceId,
    authorUserId: input.authorUserId,
    body: source.body,
    hashtags: source.hashtags,
    socialAccountIds: source.variants
      .filter((variant) => !variant.isOriginal && variant.socialAccountId)
      .map((variant) => variant.socialAccountId as string),
    postType: postTypeOf(source),
  });
}

export async function countPosts(workspaceId: string): Promise<number> {
  const rows = await db
    .select({ value: sql<number>`count(*)::int` })
    .from(posts)
    .where(and(eq(posts.workspaceId, workspaceId), isNull(posts.publishedAt)));
  return Number(rows[0]?.value ?? 0);
}
