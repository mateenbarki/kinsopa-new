/**
 * Posts whose stored files their platform would refuse: they were uploaded before this
 * browser prepared everything. The files are converted here and put back into the post,
 * which keeps its text and its time.
 */
import type { PlatformKey, PostDTO, PostVariantDTO } from '@kinsopa/shared';
import type { PublishInput } from './run';

const hasFailed = (target: PostVariantDTO): boolean =>
  target.status === 'failed' || target.status === 'needs_review';

/**
 * What to run for these targets of a post, or null when none of them needs its files
 * prepared. Targets that had failed are all sent again afterwards.
 */
export function preparationFor(post: PostDTO, targets: PostVariantDTO[]): PublishInput | null {
  const unprepared = targets.filter((target) => target.needsPreparation && target.socialAccountId);
  const first = unprepared[0];
  if (!first) return null;
  return {
    workspaceId: post.workspaceId,
    postId: post.id,
    postType: post.postType,
    accounts: unprepared.map((target) => ({
      id: target.socialAccountId!,
      platform: target.platform as PlatformKey,
    })),
    media: first.media.map((item, index) => ({
      source: 'asset',
      fileName: item.kind === 'video' ? 'Video' : `Image ${index + 1}`,
      kind: item.kind,
      fit: item.fit ?? null,
      choiceFor: (accountId) => {
        const own = unprepared.find((target) => target.socialAccountId === accountId)?.media[index];
        if (!own?.assetId) throw new Error('A file of this post is no longer stored.');
        return { assetId: own.assetId, fit: own.fit ?? null };
      },
    })),
    scheduled: unprepared.every((target) => !hasFailed(target)) && post.scheduledAt !== null,
    then: {
      kind: 'prepare',
      postId: post.id,
      targets: Object.fromEntries(unprepared.map((target) => [target.socialAccountId!, target.id])),
      retry: targets.filter(hasFailed).map((target) => target.id),
    },
  };
}
