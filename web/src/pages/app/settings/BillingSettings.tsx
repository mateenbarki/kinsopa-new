import { PLAN_DEFINITIONS } from '@kinsopa/shared';
import { Button, ButtonLink } from '../../../components/ui/Button';
import { Card, CardBody, CardHeader } from '../../../components/ui/Card';
import { LoadingBlock } from '../../../components/ui/Feedback';
import { useToast } from '../../../components/ui/Toast';
import { useBillingPortal } from '../../../lib/billing';
import { errorMessage } from '../../../lib/errors';
import { useWorkspaceState } from '../../../lib/workspace';

export function BillingSettings() {
  const { me, workspace } = useWorkspaceState();
  const portal = useBillingPortal();
  const toast = useToast();
  if (!me) return <LoadingBlock label="Loading your plan" />;

  const { subscription } = me;
  const plan = PLAN_DEFINITIONS.find((item) => item.key === subscription.planKey);
  const until = subscription.currentPeriodEnd
    ? new Date(subscription.currentPeriodEnd).toLocaleDateString()
    : null;

  // A team member relies on the owner's plan and has nothing to buy.
  const memberOnly = workspace && workspace.role !== 'owner';

  let title = 'No plan yet';
  let detail = 'Choose a plan to start posting. Everything you’ve saved is still here.';
  if (subscription.complimentary) {
    title = 'Complimentary access';
    detail = 'There is nothing to pay on this account.';
  } else if (subscription.active && plan) {
    title = `${plan.name} plan`;
    detail = subscription.cancelAtPeriodEnd ? `Ends on ${until}.` : `Renews on ${until}.`;
  } else if (subscription.manageable) {
    title = 'Your payment needs attention';
    detail = 'Update your payment method to unlock posting again.';
  } else if (memberOnly) {
    title = workspace.active ? 'Covered by the workspace owner' : 'This workspace is paused';
    detail = workspace.active
      ? 'The owner’s plan covers your access.'
      : 'Ask the workspace owner to renew their plan.';
  }

  return (
    <Card>
      <CardHeader title={title} description={detail} />
      {subscription.complimentary || (memberOnly && !subscription.manageable) ? null : (
        <CardBody>
          {subscription.manageable ? (
            <Button
              size="sm"
              loading={portal.isPending}
              onClick={() =>
                portal.mutate(undefined, {
                  onError: (error) => toast.error(errorMessage(error, 'Billing couldn’t open.')),
                })
              }
            >
              Manage billing
            </Button>
          ) : (
            <ButtonLink to="/choose-plan" size="sm">
              Choose a plan
            </ButtonLink>
          )}
        </CardBody>
      )}
    </Card>
  );
}
