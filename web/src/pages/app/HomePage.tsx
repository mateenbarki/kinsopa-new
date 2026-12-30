import { Link, useOutletContext } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  CalendarDays,
  FileText,
  Link2,
  Plus,
  Send,
} from 'lucide-react';
import { PLATFORM_CAPABILITIES, PLATFORM_KEYS, type PlatformStatusDTO } from '@kinsopa/shared';
import { Card, CardBody, CardHeader, PageHeader } from '../../components/ui/Card';
import { Button, ButtonLink } from '../../components/ui/Button';
import {
  AccountStatusPill,
  EmptyState,
  ErrorState,
  LoadingBlock,
  StatusPill,
} from '../../components/ui/Feedback';
import { PlatformMark } from '../../components/PlatformMark';
import { useWorkspaceState } from '../../lib/workspace';
import { useConnections, usePlatforms, usePosts, useWorkspace } from '../../lib/queries';
import { ApiClientError } from '../../lib/api';

interface ShellContext {
  openCompose: () => void;
}

export function HomePage() {
  const { openCompose } = useOutletContext<ShellContext>();
  const { workspaceId, workspace } = useWorkspaceState();
  const workspaceQuery = useWorkspace(workspaceId);
  const connections = useConnections(workspaceId);
  const platforms = usePlatforms();
  const drafts = usePosts(workspaceId, { status: 'draft' });

  if (!workspaceId) {
    return (
      <EmptyState
        icon={Plus}
        title="Create your first workspace"
        description="Workspaces keep accounts, posts and people separate. Create one to start writing."
        action={<ButtonLink to="/onboarding">Set up a workspace</ButtonLink>}
      />
    );
  }

  const accounts = connections.data?.accounts ?? [];
  const accountLimit = workspaceQuery.data?.plan.accountLimit ?? 0;
  const platformList: PlatformStatusDTO[] = platforms.data?.platforms ?? [];
  const availablePlatforms = platformList.filter((platform) => platform.state === 'available');
  const needsAttention = accounts.filter(
    (account) => account.status === 'reconnect_needed' || account.status === 'permission_missing',
  );
  const expiring = accounts.filter((account) => account.status === 'expiring');
  const recentDrafts = (drafts.data?.posts ?? []).slice(0, 4);
  const loadError =
    workspaceQuery.error instanceof ApiClientError
      ? workspaceQuery.error.message
      : workspaceQuery.error
        ? 'This workspace could not be loaded.'
        : null;

  return (
    <>
      <PageHeader
        title={workspace?.name ?? 'Home'}
        description="Failures and expiring connections come first. Then what you published recently, and the drafts waiting for you."
        action={
          <Button onClick={openCompose} icon={<Plus className="size-4" aria-hidden="true" />}>
            Create
          </Button>
        }
      />

      {workspaceQuery.isLoading ? <LoadingBlock label="Loading workspace" /> : null}
      {loadError ? (
        <ErrorState message={loadError} onRetry={() => void workspaceQuery.refetch()} />
      ) : null}

      {workspaceQuery.data ? (
        <div className="space-y-5">
          {needsAttention.length > 0 || expiring.length > 0 ? (
            <Card className="border-[#f0c9c7]">
              <CardHeader
                title="Needs attention"
                description="Fix these before your next publish."
                action={
                  <ButtonLink to="/app/connections" variant="secondary" size="sm">
                    Open connections
                  </ButtonLink>
                }
              />
              <CardBody className="space-y-2">
                {[...needsAttention, ...expiring].map((account) => (
                  <div
                    key={account.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-line px-3 py-2"
                  >
                    <div className="flex items-center gap-2.5">
                      <PlatformMark platform={account.platform} size={26} />
                      <div>
                        <p className="text-[13px] font-medium text-ink">{account.displayName}</p>
                        <p className="text-[11.5px] text-muted">
                          {PLATFORM_CAPABILITIES[account.platform as keyof typeof PLATFORM_CAPABILITIES]
                            ?.label ?? account.platform}
                        </p>
                      </div>
                    </div>
                    <AccountStatusPill status={account.status} />
                  </div>
                ))}
              </CardBody>
            </Card>
          ) : null}

          {accounts.length === 0 ? (
            <Card>
              <CardHeader
                title="No accounts connected yet"
                description={`0 of ${accountLimit || '—'} accounts used. Connecting is how a post reaches a platform.`}
              />
              <CardBody className="space-y-3">
                <p className="text-[13px] leading-6 text-muted">
                  {availablePlatforms.length === 0
                    ? 'No platform is configured on this deployment yet. Each one shows “Not available yet” with the exact reason, and none of them can be published to until it is configured.'
                    : `${availablePlatforms.map((platform) => platform.label).join(', ')} ${availablePlatforms.length === 1 ? 'is' : 'are'} ready to connect.`}
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <ButtonLink
                    to="/app/connections"
                    variant="secondary"
                    icon={<Link2 className="size-4" aria-hidden="true" />}
                  >
                    Review connections
                  </ButtonLink>
                  <Button variant="ghost" onClick={openCompose}>
                    Write a draft instead
                  </Button>
                </div>
              </CardBody>
            </Card>
          ) : null}

          <div className="grid gap-5 lg:grid-cols-[1.2fr_0.8fr]">
            <Card>
              <CardHeader
                title="Recent publishes"
                description="Each account gets its own status, its own job and its own live link."
                action={
                  <ButtonLink to="/app/posts?tab=published" variant="ghost" size="sm">
                    View all
                  </ButtonLink>
                }
              />
              <CardBody>
                <div className="flex items-start gap-3 rounded-control border border-dashed border-line bg-canvas px-4 py-6">
                  <Send className="mt-0.5 size-4 shrink-0 text-muted" aria-hidden="true" />
                  <div>
                    <p className="text-[13px] font-medium text-ink">Nothing published yet</p>
                    <p className="mt-1 text-[12.5px] leading-5 text-muted">
                      Publishing goes live with the composer in the next phase. Until then Kinsopa
                      never claims a post was published.
                    </p>
                  </div>
                </div>
              </CardBody>
            </Card>

            <Card>
              <CardHeader title="Account health" description="Connected, expiring, or needing a reconnect." />
              <CardBody className="space-y-2.5">
                {PLATFORM_KEYS.slice(0, 5).map((key) => {
                  const count = accounts.filter((account) => account.platform === key).length;
                  const availability = platformList.find((platform) => platform.key === key);
                  return (
                    <div key={key} className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <PlatformMark platform={key} size={24} />
                        <span className="truncate text-[12.5px] text-ink">
                          {PLATFORM_CAPABILITIES[key].label}
                        </span>
                      </div>
                      {count > 0 ? (
                        <StatusPill tone="green" icon={Link2}>
                          {count} connected
                        </StatusPill>
                      ) : (
                        <span className="shrink-0 text-[11.5px] text-muted">
                          {availability?.state === 'available' ? 'Not connected' : 'Not available yet'}
                        </span>
                      )}
                    </div>
                  );
                })}
                <Link
                  to="/app/connections"
                  className="mt-1 inline-flex items-center gap-1 text-[12.5px] font-medium text-deep-green hover:underline"
                >
                  All connections
                  <ArrowRight className="size-3.5" aria-hidden="true" />
                </Link>
              </CardBody>
            </Card>
          </div>

          <Card>
            <CardHeader
              title="Drafts"
              description="Text and settings are saved. Media is not — it is never stored."
              action={
                <ButtonLink to="/app/posts?tab=drafts" variant="ghost" size="sm">
                  All drafts
                </ButtonLink>
              }
            />
            <CardBody>
              {drafts.isLoading ? <LoadingBlock label="Loading drafts" /> : null}
              {drafts.error ? (
                <ErrorState
                  message={
                    drafts.error instanceof ApiClientError
                      ? drafts.error.message
                      : 'Drafts could not be loaded.'
                  }
                  onRetry={() => void drafts.refetch()}
                />
              ) : null}
              {!drafts.isLoading && recentDrafts.length === 0 ? (
                <EmptyState
                  icon={FileText}
                  title="No drafts yet"
                  description="Start with one sentence. You can adapt it per platform before publishing."
                  action={<Button onClick={openCompose}>Write a draft</Button>}
                />
              ) : null}
              {recentDrafts.length > 0 ? (
                <ul className="divide-y divide-line">
                  {recentDrafts.map((post) => (
                    <li key={post.id} className="flex flex-wrap items-start justify-between gap-3 py-3 first:pt-0 last:pb-0">
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[13px] text-ink">
                          {post.body.trim() || 'Untitled draft'}
                        </p>
                        <p className="mt-0.5 text-[11.5px] text-muted">
                          Updated {new Date(post.updatedAt).toLocaleDateString()} ·{' '}
                          {post.variants.filter((variant) => !variant.isOriginal).length} account
                          version
                          {post.variants.filter((variant) => !variant.isOriginal).length === 1
                            ? ''
                            : 's'}
                        </p>
                      </div>
                      <Link
                        to="/app/posts?tab=drafts"
                        className="shrink-0 text-[12.5px] font-medium text-deep-green hover:underline"
                      >
                        Open
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : null}
            </CardBody>
          </Card>

          <Card className="bg-canvas">
            <CardBody className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <CalendarDays className="mt-0.5 size-4 shrink-0 text-muted" aria-hidden="true" />
                <p className="text-[12.5px] leading-5 text-muted">
                  Scheduling and analytics are coming soon. They are not included in any plan yet, and
                  no sample data is shown for them.
                </p>
              </div>
              <ButtonLink to="/app/calendar" variant="secondary" size="sm">
                See what&apos;s coming
              </ButtonLink>
            </CardBody>
          </Card>

          {accounts.some((account) => account.status === 'reconnect_needed') ? (
            <p className="flex items-center gap-2 text-[12px] text-[#a3231f]">
              <AlertTriangle className="size-3.5" aria-hidden="true" />
              A connection needs reconnecting before it can publish again.
            </p>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
