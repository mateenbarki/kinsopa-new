import { Card, CardBody, CardHeader } from '../../../components/ui/Card';
import { EmptyState, ErrorState, LoadingBlock } from '../../../components/ui/Feedback';
import { useWorkspaceState } from '../../../lib/workspace';
import { useWorkspace } from '../../../lib/queries';
import { errorMessage } from '../../../lib/errors';

export function UsageSettings() {
  const { workspaceId, me } = useWorkspaceState();
  const detail = useWorkspace(workspaceId);

  if (!workspaceId) {
    return <EmptyState title="No workspace yet" description="Create a workspace first." />;
  }
  if (detail.error) {
    return (
      <ErrorState
        message={errorMessage(detail.error, 'Usage could not be loaded.')}
        onRetry={() => void detail.refetch()}
      />
    );
  }
  if (!detail.data || !me) return <LoadingBlock label="Loading usage" />;

  const { usage } = detail.data;
  const rows = [
    ['Publishes this month', usage.publishesThisMonth, usage.publishesPerMonth ?? 'Unlimited'],
    ['Connected accounts', usage.accounts, usage.accountLimit],
    ['Members', usage.members, usage.userLimit],
    ['Workspaces you own', me.limits.workspacesUsed, me.limits.workspaceLimit],
  ] as const;

  return (
    <Card>
      <CardHeader title="Usage" />
      <CardBody>
        <dl className="divide-y divide-line text-sm">
          {rows.map(([label, used, limit]) => (
            <div key={label} className="flex justify-between gap-3 py-2.5">
              <dt className="text-muted">{label}</dt>
              <dd className="font-medium text-ink">
                {used} of {limit}
              </dd>
            </div>
          ))}
        </dl>
      </CardBody>
    </Card>
  );
}
