import { Link } from 'react-router-dom';
import { Plus } from 'lucide-react';
import { PlatformRow } from '../../components/brand/PlatformRow';
import { PlatformMark } from '../../components/PlatformMark';
import { Button, ButtonLink } from '../../components/ui/Button';
import { Card, CardBody, CardHeader, PageHeader } from '../../components/ui/Card';
import { AccountStatusPill, EmptyState, ErrorState, LoadingBlock } from '../../components/ui/Feedback';
import { errorMessage } from '../../lib/errors';
import { useConnections, usePosts } from '../../lib/queries';
import { useShell } from '../../lib/shell';
import { useWorkspaceState } from '../../lib/workspace';

export function HomePage() {
  const { openCompose } = useShell();
  const { workspaceId, workspace } = useWorkspaceState();
  const connections = useConnections(workspaceId);
  const drafts = usePosts(workspaceId, { status: 'draft' });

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

  const accounts = connections.data?.accounts ?? [];
  const attention = accounts.filter((account) =>
    ['reconnect_needed', 'permission_missing', 'expiring'].includes(account.status),
  );
  const recent = (drafts.data?.posts ?? []).slice(0, 4);

  return (
    <>
      <PageHeader
        title={workspace?.name ?? 'Home'}
        action={
          <Button onClick={openCompose} icon={<Plus className="size-4" aria-hidden="true" />}>
            New post
          </Button>
        }
      />

      <div className="space-y-4">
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

        {drafts.isLoading ? <LoadingBlock label="Loading your drafts" /> : null}
        {drafts.error ? (
          <ErrorState
            message={errorMessage(drafts.error, 'Your drafts couldn’t be loaded.')}
            onRetry={() => void drafts.refetch()}
          />
        ) : null}
        {drafts.data && recent.length === 0 ? (
          <EmptyState
            title="Nothing here yet"
            description="Write your first post. You can save it and come back."
            action={<Button onClick={openCompose}>Write a post</Button>}
          />
        ) : null}
        {recent.length > 0 ? (
          <Card>
            <CardHeader
              title="Drafts"
              action={
                <ButtonLink to="/app/posts?tab=draft" variant="ghost" size="sm">
                  All drafts
                </ButtonLink>
              }
            />
            <CardBody>
              <ul className="divide-y divide-line">
                {recent.map((post) => (
                  <li key={post.id} className="flex items-center justify-between gap-3 py-2.5">
                    <p className="truncate text-[13px] text-ink">{post.body.trim() || 'Untitled draft'}</p>
                    <span className="shrink-0 text-xs text-muted">{new Date(post.updatedAt).toLocaleDateString()}</span>
                  </li>
                ))}
              </ul>
            </CardBody>
          </Card>
        ) : null}

        <Link to="/app/connections" className="flex flex-wrap items-center gap-3 rounded-card border border-line px-5 py-4">
          <span className="mr-auto text-sm font-semibold text-ink">
            {accounts.length ? `${accounts.length} connected` : 'No accounts connected yet'}
          </span>
          <PlatformRow size="small" />
        </Link>
      </div>
    </>
  );
}
