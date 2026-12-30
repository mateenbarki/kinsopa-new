import { useState } from 'react';
import {
  PLATFORM_CAPABILITIES,
  PLATFORM_DISPLAY_ORDER,
  hasPermission,
  type SocialAccountDTO,
} from '@kinsopa/shared';
import { Card, CardBody, PageHeader } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import {
  AccountStatusPill,
  EmptyState,
  ErrorState,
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
  useWorkspace,
} from '../../lib/queries';
import { errorMessage } from '../../lib/errors';

export function ConnectionsPage() {
  const { workspaceId, workspace } = useWorkspaceState();
  const connections = useConnections(workspaceId);
  const detail = useWorkspace(workspaceId);
  const disconnect = useDisconnectAccount(workspaceId);
  const toast = useToast();
  const [removing, setRemoving] = useState<SocialAccountDTO | null>(null);

  if (!workspaceId || !workspace) {
    return (
      <EmptyState title="No workspace yet" description="Create a workspace to connect accounts." />
    );
  }

  const error = connections.error ?? detail.error;
  if (error) {
    return (
      <ErrorState
        message={errorMessage(error, 'Connections could not be loaded.')}
        onRetry={() => {
          void connections.refetch();
          void detail.refetch();
        }}
      />
    );
  }
  if (!connections.data || !detail.data) {
    return <LoadingBlock label="Loading connections" />;
  }

  const accounts = connections.data.accounts.filter((account) => account.status !== 'disconnected');
  const canManage = hasPermission(workspace.role, 'connection:manage');

  return (
    <>
      <PageHeader
        title="Connections"
        description={`${detail.data.usage.accounts} of ${detail.data.usage.accountLimit} accounts connected.`}
      />

      <div className="space-y-4">
        <p className="text-sm text-muted">Connecting opens one platform at a time.</p>

        <div className="grid gap-3 md:grid-cols-2">
          {PLATFORM_DISPLAY_ORDER.map((key) => {
            const capability = PLATFORM_CAPABILITIES[key];
            const connected = accounts.filter((account) => account.platform === key);

            return (
              <Card key={key}>
                <CardBody className="space-y-2.5 text-[13px] text-muted">
                  <div className="flex items-center gap-2.5">
                    <PlatformMark platform={key} size={22} />
                    <h2 className="mr-auto text-[15px] text-ink">{capability.label}</h2>
                    {capability.live ? null : (
                      <span className="rounded-full bg-soft px-2.5 py-1 text-[11px] font-semibold">Coming soon</span>
                    )}
                  </div>
                  <p>{capability.accountRequirement}</p>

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
