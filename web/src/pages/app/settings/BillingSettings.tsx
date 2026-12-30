import { Card, CardBody, CardHeader } from '../../../components/ui/Card';
import { ButtonLink } from '../../../components/ui/Button';
import { EmptyState, ErrorState, InfoNote, LoadingBlock } from '../../../components/ui/Feedback';
import { useWorkspaceState } from '../../../lib/workspace';
import { useWorkspace } from '../../../lib/queries';
import { errorMessage } from '../../../lib/errors';

export function BillingSettings() {
  const { workspaceId } = useWorkspaceState();
  const detail = useWorkspace(workspaceId);

  if (!workspaceId) {
    return <EmptyState title="No workspace yet" description="Create a workspace first." />;
  }
  if (detail.error) {
    return (
      <ErrorState
        message={errorMessage(detail.error, 'Billing could not be loaded.')}
        onRetry={() => void detail.refetch()}
      />
    );
  }
  if (!detail.data) return <LoadingBlock label="Loading plan" />;

  return (
    <Card>
      <CardHeader title={`${detail.data.plan.name} plan`} />
      <CardBody className="space-y-3">
        <InfoNote>
          Paid plans are not available yet. Checkout and the billing portal arrive with Polar
          billing; nothing is charged today.
        </InfoNote>
        <ButtonLink to="/pricing" variant="secondary" size="sm">
          See planned pricing
        </ButtonLink>
      </CardBody>
    </Card>
  );
}
