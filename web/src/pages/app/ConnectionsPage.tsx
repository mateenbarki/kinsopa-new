import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  PLATFORM_CAPABILITIES,
  PLATFORM_DISPLAY_ORDER,
  hasPermission,
  type PlatformKey,
  type PlatformStatusDTO,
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
  usePlatforms,
  useStartConnection,
  useWorkspace,
} from '../../lib/queries';
import { errorMessage } from '../../lib/errors';

/** What the callback's short flag means, in the user's words. */
function connectFailureMessage(platform: string, reason: string): string {
  const known = PLATFORM_CAPABILITIES[platform as PlatformKey];
  const label = known?.label ?? 'The account';
  switch (reason) {
    case 'denied':
      return `${label} connection was cancelled.`;
    case 'expired':
      return `That ${label} connection link expired. Please try again.`;
    case 'no_accounts':
      return `No ${label} account was found that Kinsopa can post to. ${
        known?.accountRequirement ?? ''
      }`.trim();
    case 'not_configured':
      return `Connecting ${label} is not available yet.`;
    default:
      return `We could not finish connecting ${label}. Please try again.`;
  }
}

export function ConnectionsPage() {
  const { workspaceId, workspace } = useWorkspaceState();
  const connections = useConnections(workspaceId);
  const detail = useWorkspace(workspaceId);
  const platforms = usePlatforms();
  const disconnect = useDisconnectAccount(workspaceId);
  const startConnection = useStartConnection(workspaceId);
  const toast = useToast();
  const [removing, setRemoving] = useState<SocialAccountDTO | null>(null);
  const [searchParams, setSearchParams] = useSearchParams();
  const handledReturn = useRef<string | null>(null);

  // The provider sends the browser back with ?connected=… or ?connect=failed.
  const returned = searchParams.toString();
  useEffect(() => {
    const connected = searchParams.get('connected');
    const failed = searchParams.get('connect');
    if (!connected && failed !== 'failed') return;
    if (handledReturn.current === returned) return;
    handledReturn.current = returned;

    if (connected) {
      const label = PLATFORM_CAPABILITIES[connected as PlatformKey]?.label ?? 'Account';
      toast.success(`${label} connected.`);
      void connections.refetch();
    } else {
      toast.error(
        connectFailureMessage(searchParams.get('platform') ?? '', searchParams.get('reason') ?? ''),
      );
    }
    setSearchParams({}, { replace: true });
  }, [searchParams, returned, toast, connections, setSearchParams]);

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
  const availability = new Map<string, PlatformStatusDTO>(
    (platforms.data?.platforms ?? []).map((platform) => [platform.key, platform]),
  );

  const connect = (platform: PlatformKey) => {
    startConnection.mutate(
      { platform, redirectTo: '/app/connections' },
      {
        onSuccess: ({ authorizeUrl }) => {
          window.location.assign(authorizeUrl);
        },
        onError: (failure) =>
          toast.error(
            errorMessage(
              failure,
              `We could not start connecting ${PLATFORM_CAPABILITIES[platform].label}.`,
            ),
          ),
      },
    );
  };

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
            const status = availability.get(key);
            // Before the availability call answers, fall back to the shipped flag.
            const state = status?.state ?? (capability.live ? 'available' : 'coming_soon');
            const connecting = startConnection.isPending && startConnection.variables?.platform === key;

            return (
              <Card key={key}>
                <CardBody className="space-y-2.5 text-[13px] text-muted">
                  <div className="flex items-center gap-2.5">
                    <PlatformMark platform={key} size={22} />
                    <h2 className="mr-auto text-[15px] text-ink">{capability.label}</h2>
                    {state === 'available' && canManage ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        loading={connecting}
                        onClick={() => connect(key)}
                      >
                        {connected.length > 0 ? 'Connect another' : 'Connect'}
                      </Button>
                    ) : (
                      <span className="rounded-full bg-soft px-2.5 py-1 text-[11px] font-semibold">
                        {state === 'coming_soon' ? 'Coming soon' : 'Not available'}
                      </span>
                    )}
                  </div>
                  <p>{capability.accountRequirement}</p>

                  {state === 'not_configured' && canManage && status?.missingEnvKeys.length ? (
                    <p className="text-[12px]">
                      Server setup needed: {status.missingEnvKeys.join(', ')}
                    </p>
                  ) : null}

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
