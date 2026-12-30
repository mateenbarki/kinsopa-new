import { useState } from 'react';
import {
  PLATFORM_CAPABILITIES,
  PLATFORM_KEYS,
  hasPermission,
  type SocialAccountDTO,
} from '@kinsopa/shared';
import { Card, CardBody, CardHeader, PageHeader } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import {
  AccountStatusPill,
  EmptyState,
  ErrorState,
  InfoNote,
  LoadingBlock,
} from '../../components/ui/Feedback';
import { PlatformMark } from '../../components/PlatformMark';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { AccountGroups } from '../../components/AccountGroups';
import { useToast } from '../../components/ui/Toast';
import { useWorkspaceState } from '../../lib/workspace';
import {
  useConnections,
  useDisconnectAccount,
  usePlatforms,
  useWorkspace,
} from '../../lib/queries';
import { errorMessage } from '../../lib/errors';

export function ConnectionsPage() {
  const { workspaceId, workspace } = useWorkspaceState();
  const connections = useConnections(workspaceId);
  const platforms = usePlatforms();
  const detail = useWorkspace(workspaceId);
  const disconnect = useDisconnectAccount(workspaceId);
  const toast = useToast();
  const [removing, setRemoving] = useState<SocialAccountDTO | null>(null);

  if (!workspaceId || !workspace) {
    return (
      <EmptyState title="No workspace yet" description="Create a workspace to connect accounts." />
    );
  }

  const error = connections.error ?? platforms.error ?? detail.error;
  if (error) {
    return (
      <ErrorState
        message={errorMessage(error, 'Connections could not be loaded.')}
        onRetry={() => {
          void connections.refetch();
          void platforms.refetch();
          void detail.refetch();
        }}
      />
    );
  }
  if (!connections.data || !platforms.data || !detail.data) {
    return <LoadingBlock label="Loading connections" />;
  }

  const accounts = connections.data.accounts.filter((account) => account.status !== 'disconnected');
  const canManage = hasPermission(workspace.role, 'connection:manage');

  return (
    <>
      <PageHeader
        title="Connections"
        description={`${accounts.length} of ${detail.data.plan.accountLimit} accounts on the ${detail.data.plan.name} plan.`}
      />

      <div className="space-y-5">
        <InfoNote>
          Connecting accounts is not available yet. It arrives platform by platform, starting with
          Facebook Pages and Instagram.
        </InfoNote>

        <div className="grid gap-3 md:grid-cols-2">
          {PLATFORM_KEYS.map((key) => {
            const capability = PLATFORM_CAPABILITIES[key];
            const availability = platforms.data.platforms.find((item) => item.key === key);
            const connected = accounts.filter((account) => account.platform === key);

            return (
              <Card key={key}>
                <CardHeader
                  title={
                    <span className="flex items-center gap-2">
                      <PlatformMark platform={key} size={24} />
                      {capability.label}
                    </span>
                  }
                  action={
                    <Button variant="secondary" size="sm" disabled>
                      Connect
                    </Button>
                  }
                />
                <CardBody className="space-y-2.5 text-[12.5px] text-muted">
                  <p className="font-medium text-ink">
                    Not available yet. {availability?.reason}
                  </p>
                  <p>{capability.accountRequirement}</p>
                  <ul className="list-disc space-y-0.5 pl-4">
                    {capability.permissions.map((permission) => (
                      <li key={permission}>{permission}</li>
                    ))}
                  </ul>
                  {capability.approvalRequirement ? <p>{capability.approvalRequirement}</p> : null}

                  {connected.map((account) => (
                    <div
                      key={account.id}
                      className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-2.5"
                    >
                      <span className="truncate text-ink">{account.displayName}</span>
                      <span className="flex items-center gap-2">
                        <AccountStatusPill status={account.status} />
                        {canManage ? (
                          <Button variant="ghost" size="sm" onClick={() => setRemoving(account)}>
                            Disconnect
                          </Button>
                        ) : null}
                      </span>
                    </div>
                  ))}
                </CardBody>
              </Card>
            );
          })}
        </div>

        <AccountGroups
          workspaceId={workspaceId}
          accounts={accounts}
          groups={connections.data.groups}
          canManage={canManage}
        />
      </div>

      <ConfirmDialog
        open={removing !== null}
        title={`Disconnect ${removing?.displayName ?? 'account'}?`}
        description="Kinsopa deletes the stored access for this account. Posts already published stay on the platform."
        confirmLabel="Disconnect"
        busy={disconnect.isPending}
        onClose={() => setRemoving(null)}
        onConfirm={() => {
          if (!removing) return;
          disconnect.mutate(removing.id, {
            onSuccess: () => {
              toast.success('Account disconnected.');
              setRemoving(null);
            },
            onError: (failure) =>
              toast.error(errorMessage(failure, 'The account could not be disconnected.')),
          });
        }}
      />
    </>
  );
}
