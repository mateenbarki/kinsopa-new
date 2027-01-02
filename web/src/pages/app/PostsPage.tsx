import { useDeferredValue, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  CalendarClock,
  Copy,
  ExternalLink,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Send,
  Trash2,
  XCircle,
} from 'lucide-react';
import {
  PLATFORM_CAPABILITIES,
  VISIBLE_PLATFORM_KEYS,
  type PlatformKey,
  type PostDTO,
  type PostVariantDTO,
} from '@kinsopa/shared';
import { Card, CardBody, PageHeader } from '../../components/ui/Card';
import { Button, ButtonLink } from '../../components/ui/Button';
import {
  EmptyState,
  ErrorState,
  LoadingBlock,
  PostStatusPill,
} from '../../components/ui/Feedback';
import { PlatformIcon } from '../../components/brand/PlatformIcon';
import { useToast } from '../../components/ui/Toast';
import { useWorkspaceState } from '../../lib/workspace';
import {
  useCancelPost,
  useDeletePost,
  useDuplicatePost,
  usePosts,
  useRetryTargets,
  type PostsFilters,
} from '../../lib/queries';
import { errorMessage } from '../../lib/errors';
import { formatInZone } from '../../lib/schedule';
import { preparationFor } from '../../lib/publishing/prepare';
import { usePublishing } from '../../lib/publishing/PublishProvider';
import { forgetLocalDraft } from '../../lib/media/localDrafts';

const TABS: { key: PostsFilters['status']; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'scheduled', label: 'Scheduled' },
  { key: 'published', label: 'Posted' },
  { key: 'draft', label: 'Drafts' },
];

const IN_FLIGHT = new Set(['queued', 'publishing', 'processing']);

export function PostsPage() {
  const { workspaceId } = useWorkspaceState();
  const [params, setParams] = useSearchParams();
  const tab = (params.get('tab') ?? 'all') as PostsFilters['status'];
  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search.trim());
  const [platform, setPlatform] = useState('');

  const activeTab = TABS.some((item) => item.key === tab) ? tab : 'all';
  const posts = usePosts(workspaceId, {
    status: activeTab,
    ...(platform ? { platform } : {}),
    ...(deferredSearch ? { q: deferredSearch } : {}),
  });
  const duplicate = useDuplicatePost(workspaceId);
  const remove = useDeletePost(workspaceId);
  const retry = useRetryTargets(workspaceId);
  const cancel = useCancelPost(workspaceId);
  const publishing = usePublishing();
  const toast = useToast();

  const setTab = (next: string) => {
    const nextParams = new URLSearchParams(params);
    if (next === 'all') nextParams.delete('tab');
    else nextParams.set('tab', next);
    setParams(nextParams, { replace: true });
  };

  const items = posts.data?.posts ?? [];

  /** Converts stored files these targets need, here. False when none of them needs it. */
  const prepare = (post: PostDTO, targets: PostVariantDTO[]): boolean => {
    const input = preparationFor(post, targets);
    if (!input) return false;
    if (!publishing.start(input, () => undefined)) {
      toast.error('Another post is still being prepared. Try again when it is done.');
    }
    return true;
  };

  return (
    <>
      <PageHeader title="Posts" description="Everything you’ve written, scheduled and published." />

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div
          role="tablist"
          aria-label="Post status"
          className="inline-flex flex-wrap items-center gap-1 rounded-control border border-line bg-surface p-1"
        >
          {TABS.map((item) => (
            <button
              key={item.key}
              role="tab"
              type="button"
              aria-selected={activeTab === item.key}
              onClick={() => setTab(item.key)}
              className={`rounded-control px-3 py-1.5 text-[13px] font-medium transition-colors ${
                activeTab === item.key ? 'bg-rose text-white' : 'text-muted hover:text-ink'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="relative min-w-[180px] flex-1">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted"
            aria-hidden="true"
          />
          <label htmlFor="post-search" className="sr-only">
            Search posts
          </label>
          <input
            id="post-search"
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search post text"
            className="w-full rounded-input border border-line bg-surface py-2 pl-9 pr-3 text-sm text-ink placeholder:text-muted/70 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-deep-pink"
          />
        </div>

        <div className="w-[170px]">
          <label htmlFor="platform-filter" className="sr-only">
            Filter by platform
          </label>
          <select
            id="platform-filter"
            value={platform}
            onChange={(event) => setPlatform(event.target.value)}
            className="w-full rounded-input border border-line bg-surface px-3 py-2 text-sm text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-deep-pink"
          >
            <option value="">All platforms</option>
            {VISIBLE_PLATFORM_KEYS.map((key) => (
              <option key={key} value={key}>
                {PLATFORM_CAPABILITIES[key].label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {posts.isLoading ? <LoadingBlock label="Loading posts" /> : null}
      {posts.error ? (
        <ErrorState
          message={errorMessage(posts.error, 'Posts could not be loaded.')}
          onRetry={() => void posts.refetch()}
        />
      ) : null}

      {!posts.isLoading && !posts.error && items.length === 0 ? (
        <EmptyState
          icon={Send}
          title={
            activeTab === 'scheduled'
              ? 'Nothing scheduled'
              : activeTab === 'published'
                ? 'Nothing published yet'
                : activeTab === 'draft'
                  ? 'No drafts'
                  : 'No posts yet'
          }
          description={
            activeTab === 'scheduled'
              ? 'Schedule a post and it will publish on time, even with the browser closed.'
              : activeTab === 'published'
                ? 'Your published posts and their links will show up here.'
                : 'Write your first post and it will show up here.'
          }
          action={
            <ButtonLink to="/app/create" icon={<Plus className="size-4" aria-hidden="true" />}>
              Create a post
            </ButtonLink>
          }
        />
      ) : null}

      {items.length > 0 ? (
        <ul className="space-y-3">
          {items.map((post) => (
            <PostRow
              key={post.id}
              post={post}
              onDuplicate={() =>
                duplicate.mutate(post.id, {
                  onSuccess: (copy) => {
                    const hadFiles =
                      post.localMedia.length > 0 ||
                      post.variants.some((variant) => variant.media.length > 0);
                    const hasFiles = copy.post.variants.some((variant) => variant.media.length > 0);
                    toast.success(
                      hadFiles && !hasFiles
                        ? 'Copied into a new draft. Its files are no longer stored, so add them again.'
                        : 'Copied into a new draft.',
                    );
                  },
                  onError: (error) => toast.error(errorMessage(error, 'The post could not be copied.')),
                })
              }
              onDelete={() =>
                remove.mutate(post.id, {
                  onSuccess: () => {
                    void forgetLocalDraft(post.id);
                    toast.success('Draft deleted.');
                  },
                  onError: (error) => toast.error(errorMessage(error, 'The post could not be deleted.')),
                })
              }
              onPrepare={() => prepare(post, post.variants)}
              onRetry={(variantId) => {
                const failed = post.variants.filter((variant) =>
                  variantId
                    ? variant.id === variantId
                    : variant.status === 'failed' || variant.status === 'needs_review',
                );
                if (prepare(post, failed)) return;
                retry.mutate(
                  { postId: post.id, variantIds: variantId ? [variantId] : undefined },
                  {
                    onSuccess: () => toast.success('Retrying that account only.'),
                    onError: (error) => toast.error(errorMessage(error, 'That retry did not start.')),
                  },
                );
              }}
              onCancel={() =>
                cancel.mutate(post.id, {
                  onSuccess: () => toast.success('Cancelled. Nothing was published.'),
                  onError: (error) => toast.error(errorMessage(error, 'That post could not be cancelled.')),
                })
              }
              busy={duplicate.isPending || remove.isPending || retry.isPending || cancel.isPending}
            />
          ))}
        </ul>
      ) : null}
    </>
  );
}

function PostRow({
  post,
  onDuplicate,
  onDelete,
  onRetry,
  onPrepare,
  onCancel,
  busy,
}: {
  post: PostDTO;
  onDuplicate: () => void;
  onDelete: () => void;
  onRetry: (variantId?: string) => void;
  onPrepare: () => void;
  onCancel: () => void;
  busy: boolean;
}) {
  const targets = post.variants.filter((variant) => !variant.isOriginal);
  const scheduled = post.scheduledAt && IN_FLIGHT.has(post.status);
  const waitingUnprepared = targets.some(
    (variant) => variant.status === 'queued' && variant.needsPreparation,
  );
  const failedTargets = targets.filter(
    (variant) => variant.status === 'failed' || variant.status === 'needs_review',
  );

  return (
    <Card as="li">
      <CardBody className="space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <p className="whitespace-pre-wrap text-[13.5px] leading-6 text-ink">
              {post.body.trim() ||
                (post.postType === 'story' ? 'Story post' : 'Untitled draft')}
            </p>
            <p className="mt-1 text-[11.5px] text-muted">
              {post.postType === 'story' ? 'Story · ' : ''}
              Created {new Date(post.createdAt).toLocaleDateString()}
              {post.publishedAt
                ? ` · Published ${new Date(post.publishedAt).toLocaleDateString()}`
                : scheduled
                  ? ` · Scheduled for ${formatInZone(post.scheduledAt as string, post.timeZone)}`
                  : ' · Not published'}
            </p>
          </div>
          <PostStatusPill status={post.status} />
        </div>

        {targets.length > 0 ? (
          <ul className="space-y-1.5 border-t border-line pt-2.5">
            {targets.map((variant) => (
              <TargetRow key={variant.id} variant={variant} onRetry={() => onRetry(variant.id)} />
            ))}
          </ul>
        ) : null}

        {waitingUnprepared ? (
          <p className="text-[12.5px] leading-snug text-[#6b5320]">
            A file of this post has to be converted before it can go out. Kinsopa does that on your
            device: prepare it before the scheduled time.
          </p>
        ) : null}

        <div className="flex flex-wrap items-center gap-2 border-t border-line pt-2.5">
          {post.status === 'draft' ? (
            <>
              <ButtonLink
                to={`/app/compose?draft=${post.id}`}
                variant="secondary"
                size="sm"
                icon={<Pencil className="size-3.5" aria-hidden="true" />}
              >
                Edit
              </ButtonLink>
              <Button
                variant="ghost"
                size="sm"
                onClick={onDelete}
                disabled={busy}
                icon={<Trash2 className="size-3.5" aria-hidden="true" />}
              >
                Delete
              </Button>
            </>
          ) : null}

          {scheduled ? (
            <Button
              variant="secondary"
              size="sm"
              onClick={onCancel}
              disabled={busy}
              icon={<XCircle className="size-3.5" aria-hidden="true" />}
            >
              Cancel
            </Button>
          ) : null}

          {waitingUnprepared ? (
            <Button
              size="sm"
              onClick={onPrepare}
              disabled={busy}
              icon={<RefreshCw className="size-3.5" aria-hidden="true" />}
            >
              Prepare files
            </Button>
          ) : null}

          {failedTargets.length > 0 ? (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => onRetry()}
              disabled={busy}
              icon={<RefreshCw className="size-3.5" aria-hidden="true" />}
            >
              Retry failed
            </Button>
          ) : null}

          <Button
            variant="ghost"
            size="sm"
            onClick={onDuplicate}
            disabled={busy}
            icon={<Copy className="size-3.5" aria-hidden="true" />}
          >
            Use again
          </Button>

          {post.publishedAt ? (
            <span className="text-[11.5px] text-muted">
              To remove a live post, delete it on the platform.
            </span>
          ) : null}
        </div>
      </CardBody>
    </Card>
  );
}

function TargetRow({ variant, onRetry }: { variant: PostVariantDTO; onRetry: () => void }) {
  const platform = variant.platform as PlatformKey | null;
  const failed = variant.status === 'failed' || variant.status === 'needs_review';

  return (
    <li className="flex flex-wrap items-center gap-2 text-[12.5px]">
      {platform ? <PlatformIcon platform={platform} size={15} /> : null}
      <span className="truncate font-medium text-ink">
        {variant.accountName ?? PLATFORM_CAPABILITIES[platform ?? 'facebook']?.label ?? 'Account'}
      </span>
      <PostStatusPill status={variant.status} />
      {variant.statusDetail && variant.status !== 'published' ? (
        <span className={`min-w-0 flex-1 truncate ${failed ? 'text-[#a3231f]' : 'text-muted'}`}>
          {variant.statusDetail}
        </span>
      ) : (
        <span className="min-w-0 flex-1" />
      )}
      {variant.attempts > 1 ? (
        <span className="text-[11px] text-muted">{variant.attempts} attempts</span>
      ) : null}
      {variant.remoteUrl ? (
        <a
          href={variant.remoteUrl}
          target="_blank"
          rel="noreferrer noopener"
          className="inline-flex items-center gap-1 font-semibold text-rose hover:text-rose-hover"
        >
          View
          <ExternalLink className="size-3" aria-hidden="true" />
        </a>
      ) : null}
      {failed ? (
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex items-center gap-1 rounded-control border border-line px-2 py-0.5 font-semibold text-ink hover:bg-soft"
        >
          <RefreshCw className="size-3" aria-hidden="true" />
          Retry
        </button>
      ) : null}
      {variant.status === 'queued' ? (
        <span className="inline-flex items-center gap-1 text-[11px] text-muted">
          <CalendarClock className="size-3" aria-hidden="true" />
          queued
        </span>
      ) : null}
    </li>
  );
}
