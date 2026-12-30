import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Link2, Plus, SquarePen, Trash2 } from 'lucide-react';
import { PLATFORM_CAPABILITIES, PLATFORM_DISPLAY_ORDER, type PostDTO } from '@kinsopa/shared';
import { PlatformIcon } from '../../components/brand/PlatformIcon';
import { PlatformMark } from '../../components/PlatformMark';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { Button, ButtonLink } from '../../components/ui/Button';
import { Card, CardBody, CardHeader, PageHeader } from '../../components/ui/Card';
import { AccountStatusPill, EmptyState, ErrorState, LoadingBlock } from '../../components/ui/Feedback';
import { useToast } from '../../components/ui/Toast';
import { errorMessage } from '../../lib/errors';
import { POST_TYPES, getPostType, postTypeOf } from '../../lib/postTypes';
import { useConnections, useDeletePost, usePosts } from '../../lib/queries';
import { useWorkspaceState } from '../../lib/workspace';

/** "Edited today" reads better than a timestamp on a list you check often. */
function editedLabel(iso: string): string {
  const edited = new Date(iso);
  const days = Math.floor((Date.now() - edited.getTime()) / 86_400_000);
  if (days <= 0) return 'Edited today';
  if (days === 1) return 'Edited yesterday';
  if (days < 7) return `Edited ${days} days ago`;
  return `Edited ${edited.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}`;
}

export function HomePage() {
  const { workspaceId } = useWorkspaceState();
  const connections = useConnections(workspaceId);
  const drafts = usePosts(workspaceId, { status: 'draft' });
  const remove = useDeletePost(workspaceId);
  const toast = useToast();
  const [removing, setRemoving] = useState<PostDTO | null>(null);

  if (!workspaceId) {
    return (
      <EmptyState
        icon={Plus}
        title="Create your first workspace"
        description="A workspace keeps one brand’s accounts and posts together."
        action={<ButtonLink to="/onboarding">Set up a workspace</ButtonLink>}
      />
    );
  }

  const accounts = (connections.data?.accounts ?? []).filter(
    (account) => account.status !== 'disconnected',
  );
  const attention = accounts.filter((account) =>
    ['reconnect_needed', 'permission_missing', 'expiring'].includes(account.status),
  );
  const recent = (drafts.data?.posts ?? []).slice(0, 5);

  return (
    <>
      <PageHeader title="Home" description="What do you want to share today?" />

      <div className="space-y-5">
        {attention.length > 0 ? (
          <Card className="border-[#f0c9c7]">
            <CardHeader
              title="Needs attention"
              action={
                <ButtonLink to="/app/connections" variant="secondary" size="sm">
                  Fix now
                </ButtonLink>
              }
            />
            <CardBody className="space-y-2">
              {attention.map((account) => (
                <div key={account.id} className="flex items-center gap-2.5 text-[13px]">
                  <PlatformMark platform={account.platform} size={18} />
                  <span className="mr-auto truncate font-medium text-ink">{account.displayName}</span>
                  <AccountStatusPill status={account.status} />
                </div>
              ))}
            </CardBody>
          </Card>
        ) : null}

        {connections.data && accounts.length === 0 ? (
          <Card className="border-rose/30 bg-accent-soft">
            <CardBody className="flex flex-col gap-4 sm:flex-row sm:items-center">
              <div className="mr-auto">
                <h2 className="font-heading text-[17px] font-semibold text-ink">
                  Connect your first account
                </h2>
                <p className="mt-1 text-[13.5px] text-muted">
                  Pick a platform and Kinsopa posts for you, everywhere at once.
                </p>
                <span className="mt-3 flex flex-wrap items-center gap-3">
                  {PLATFORM_DISPLAY_ORDER.map((platform) => (
                    <PlatformIcon key={platform} platform={platform} size={18} />
                  ))}
                  <span className="sr-only">
                    {PLATFORM_DISPLAY_ORDER.map((platform) => PLATFORM_CAPABILITIES[platform].label).join(
                      ', ',
                    )}
                  </span>
                </span>
              </div>
              <ButtonLink
                to="/app/connections"
                icon={<Link2 className="size-4" aria-hidden="true" />}
                className="shrink-0"
              >
                Connect
              </ButtonLink>
            </CardBody>
          </Card>
        ) : null}

        <ul className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {POST_TYPES.map((type) => (
            <li key={type.key}>
              <Link
                to={`/app/compose?type=${type.key}`}
                className="group flex items-center gap-3 rounded-card border border-line bg-surface px-4 py-3.5 transition-colors hover:border-rose hover:bg-accent-soft"
              >
                <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-soft text-ink transition-colors group-hover:bg-surface group-hover:text-rose">
                  <type.icon className="size-[18px]" aria-hidden="true" />
                </span>
                <span className="text-[14px] font-semibold text-ink">{type.shortLabel}</span>
              </Link>
            </li>
          ))}
        </ul>

        {drafts.isLoading ? <LoadingBlock label="Loading your drafts" /> : null}
        {drafts.error ? (
          <ErrorState
            message={errorMessage(drafts.error, 'Your drafts couldn’t be loaded.')}
            onRetry={() => void drafts.refetch()}
          />
        ) : null}

        {drafts.data ? (
          <Card>
            <CardHeader
              title="Recent drafts"
              action={
                <ButtonLink to="/app/posts?tab=draft" variant="ghost" size="sm">
                  All drafts
                </ButtonLink>
              }
            />
            {recent.length === 0 ? (
              <CardBody>
                <div className="flex flex-col items-center rounded-input border border-dashed border-line px-6 py-10 text-center">
                  <span className="mb-3 flex size-10 items-center justify-center rounded-full bg-accent-soft text-rose">
                    <SquarePen className="size-5" aria-hidden="true" />
                  </span>
                  <h3 className="font-heading text-[15px] font-semibold text-ink">No drafts yet</h3>
                  <p className="mt-1.5 max-w-sm text-[13.5px] text-muted">
                    Start a post, save it and come back when you’re ready to publish.
                  </p>
                  <ButtonLink to="/app/create" className="mt-4">
                    Create a post
                  </ButtonLink>
                </div>
              </CardBody>
            ) : (
              <CardBody className="py-1">
                <ul className="divide-y divide-line">
                  {recent.map((post) => {
                    const type = getPostType(postTypeOf(post));
                    const platforms = post.variants
                      .filter((variant) => !variant.isOriginal && variant.platform)
                      .map((variant) => variant.platform as string);
                    const preview = post.body.trim() || 'Untitled draft';

                    return (
                      <li key={post.id} className="flex items-center gap-3 py-3">
                        <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-accent-soft text-rose">
                          <type.icon className="size-4" aria-hidden="true" />
                        </span>
                        <div className="min-w-0 flex-1">
                          <Link
                            to={`/app/compose?draft=${post.id}`}
                            className="block truncate text-[13.5px] font-medium text-ink hover:text-rose"
                          >
                            {preview}
                          </Link>
                          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] text-muted">
                            <span>{type.shortLabel}</span>
                            <span aria-hidden="true">·</span>
                            <span>{editedLabel(post.updatedAt)}</span>
                            <span aria-hidden="true">·</span>
                            {platforms.length ? (
                              <span className="flex items-center gap-1.5">
                                {platforms.map((platform, index) => (
                                  <PlatformMark
                                    key={`${platform}-${index}`}
                                    platform={platform}
                                    size={13}
                                  />
                                ))}
                              </span>
                            ) : (
                              <span>No accounts chosen</span>
                            )}
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          <Link
                            to={`/app/compose?draft=${post.id}`}
                            aria-label={`Edit draft: ${preview}`}
                            className="rounded-control p-2 text-muted transition-colors hover:bg-soft hover:text-ink"
                          >
                            <SquarePen className="size-4" aria-hidden="true" />
                          </Link>
                          <button
                            type="button"
                            onClick={() => setRemoving(post)}
                            aria-label={`Delete draft: ${preview}`}
                            className="rounded-control p-2 text-muted transition-colors hover:bg-soft hover:text-[#a3231f]"
                          >
                            <Trash2 className="size-4" aria-hidden="true" />
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </CardBody>
            )}
          </Card>
        ) : null}
      </div>

      <ConfirmDialog
        open={removing !== null}
        title="Delete this draft?"
        description="The text is removed for good. Accounts and connections are not affected."
        confirmLabel="Delete draft"
        busy={remove.isPending}
        onClose={() => setRemoving(null)}
        onConfirm={() => {
          if (!removing) return;
          remove.mutate(removing.id, {
            onSuccess: () => {
              setRemoving(null);
              toast.success('Draft deleted.');
            },
            onError: (error) => toast.error(errorMessage(error, 'The draft couldn’t be deleted.')),
          });
        }}
      />
    </>
  );
}
