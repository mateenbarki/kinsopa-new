import { useDeferredValue, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Copy, ExternalLink, Plus, Search, Send, Trash2 } from 'lucide-react';
import { PLATFORM_CAPABILITIES, PLATFORM_KEYS, type PostDTO } from '@kinsopa/shared';
import { Card, CardBody, PageHeader } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import {
  AccountStatusPill,
  EmptyState,
  ErrorState,
  LoadingBlock,
  PostStatusPill,
} from '../../components/ui/Feedback';
import { PlatformMark } from '../../components/PlatformMark';
import { Select } from '../../components/ui/Field';
import { useToast } from '../../components/ui/Toast';
import { useWorkspaceState } from '../../lib/workspace';
import { useDeletePost, useDuplicatePost, usePosts, type PostsFilters } from '../../lib/queries';
import { ApiClientError } from '../../lib/api';

const TABS: { key: PostsFilters['status']; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'published', label: 'Published' },
  { key: 'failed', label: 'Failed' },
  { key: 'draft', label: 'Drafts' },
];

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
  const toast = useToast();

  const setTab = (next: string) => {
    const nextParams = new URLSearchParams(params);
    if (next === 'all') nextParams.delete('tab');
    else nextParams.set('tab', next);
    setParams(nextParams, { replace: true });
  };

  const items = posts.data?.posts ?? [];

  return (
    <>
      <PageHeader
        title="Posts"
        description="Every post keeps its own per-account status. One failed account never hides a successful one."
      />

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
              className={`rounded-[6px] px-3 py-1.5 text-[13px] font-medium ${
                activeTab === item.key ? 'bg-ink text-white' : 'text-muted hover:text-ink'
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
            className="w-full rounded-control border border-line bg-surface py-2 pl-9 pr-3 text-sm text-ink placeholder:text-muted/70 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-deep-green"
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
            className="w-full rounded-control border border-line bg-surface px-3 py-2 text-sm text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-deep-green"
          >
            <option value="">All platforms</option>
            {PLATFORM_KEYS.map((key) => (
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
          message={
            posts.error instanceof ApiClientError ? posts.error.message : 'Posts could not be loaded.'
          }
          onRetry={() => void posts.refetch()}
        />
      ) : null}

      {!posts.isLoading && !posts.error && items.length === 0 ? (
        <EmptyState
          icon={Send}
          title={
            activeTab === 'published'
              ? 'Nothing published yet'
              : activeTab === 'failed'
                ? 'No failures'
                : activeTab === 'draft'
                  ? 'No drafts yet'
                  : 'No posts yet'
          }
          description={
            activeTab === 'published'
              ? 'Publishing arrives with the composer in the next phase. Kinsopa will never show a publish that did not happen.'
              : activeTab === 'failed'
                ? 'When a platform rejects a post, it appears here with the exact error and a manual retry.'
                : 'Create a draft with your text. Per-platform versions and media come next.'
          }
          action={
            activeTab === 'draft' || activeTab === 'all' ? (
              <Button
                onClick={() => {
                  setSearch('');
                  document
                    .querySelector<HTMLButtonElement>('[data-create-trigger]')
                    ?.click();
                }}
                icon={<Plus className="size-4" aria-hidden="true" />}
                data-create-trigger
              >
                Write a draft
              </Button>
            ) : (
              <Link to="/app/connections" className="text-[13px] font-medium text-deep-green hover:underline">
                Review connections
              </Link>
            )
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
                  onSuccess: () => toast.success('Copied into a new draft. Media must be re-uploaded.'),
                  onError: (error) =>
                    toast.error(
                      error instanceof ApiClientError ? error.message : 'The post could not be copied.',
                    ),
                })
              }
              onDelete={() =>
                remove.mutate(post.id, {
                  onSuccess: () => toast.success('Draft deleted.'),
                  onError: (error) =>
                    toast.error(
                      error instanceof ApiClientError ? error.message : 'The post could not be deleted.',
                    ),
                })
              }
              busy={duplicate.isPending || remove.isPending}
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
  busy,
}: {
  post: PostDTO;
  onDuplicate: () => void;
  onDelete: () => void;
  busy: boolean;
}) {
  const accountVariants = post.variants.filter((variant) => !variant.isOriginal);

  return (
    <Card as="li">
      <CardBody className="space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <p className="whitespace-pre-wrap text-[13.5px] leading-6 text-ink">
              {post.body.trim() || 'Untitled draft'}
            </p>
            <p className="mt-1 text-[11.5px] text-muted">
              Created {new Date(post.createdAt).toLocaleDateString()} ·{' '}
              {post.publishedAt ? `Published ${new Date(post.publishedAt).toLocaleDateString()}` : 'Not published'}
            </p>
          </div>
          <PostStatusPill status={post.status} />
        </div>

        {accountVariants.length > 0 ? (
          <ul className="space-y-1.5 border-t border-line pt-2.5">
            {accountVariants.map((variant) => (
              <li key={variant.id} className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <PlatformMark platform="facebook" size={22} className="opacity-0" />
                  <span className="truncate text-[12.5px] text-muted">
                    Account version {variant.customized ? '· Customised' : '· Follows original'}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <AccountStatusPill status={variant.status} />
                  {variant.remoteUrl ? (
                    <a
                      href={variant.remoteUrl}
                      target="_blank"
                      rel="noreferrer noopener"
                      className="inline-flex items-center gap-1 text-[12px] font-medium text-deep-green hover:underline"
                    >
                      Live post
                      <ExternalLink className="size-3" aria-hidden="true" />
                    </a>
                  ) : null}
                  {variant.status === 'failed' ? (
                    <span className="text-[11.5px] text-muted" title="Publishing arrives in the next phase">
                      Retry (soon)
                    </span>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="border-t border-line pt-2.5 text-[12px] text-muted">
            No account versions — this draft has text only.
          </p>
        )}

        {post.variants.some((variant) => variant.errorMessage) ? (
          <p className="rounded-control border border-[#f0c9c7] bg-[#fdf4f3] px-3 py-2 text-[12px] text-[#a3231f]">
            {post.variants.find((variant) => variant.errorMessage)?.errorMessage}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center gap-2 border-t border-line pt-2.5">
          <Button
            variant="secondary"
            size="sm"
            onClick={onDuplicate}
            disabled={busy}
            icon={<Copy className="size-3.5" aria-hidden="true" />}
          >
            Use again
          </Button>
          {post.status === 'draft' ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={onDelete}
              disabled={busy}
              icon={<Trash2 className="size-3.5" aria-hidden="true" />}
            >
              Delete
            </Button>
          ) : null}
          {post.publishedAt ? (
            <span className="text-[11.5px] text-muted">
              Deleting a live post on the platform is not supported yet.
            </span>
          ) : null}
        </div>
      </CardBody>
    </Card>
  );
}
