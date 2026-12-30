import { useNavigate, useParams } from 'react-router-dom';
import { ROLE_LABELS, type Role } from '@kinsopa/shared';
import { AuthShell } from './auth/AuthShell';
import { Card, CardBody } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
import { ErrorState, InfoNote, LoadingBlock } from '../components/ui/Feedback';
import { useToast } from '../components/ui/Toast';
import { useWorkspaceState } from '../lib/workspace';
import { useAcceptInvitation, useInvitationPreview } from '../lib/queries';
import { errorMessage } from '../lib/errors';

export function InvitePage() {
  const { token } = useParams();
  const preview = useInvitationPreview(token);
  const accept = useAcceptInvitation();
  const { setWorkspaceId } = useWorkspaceState();
  const toast = useToast();
  const navigate = useNavigate();
  const invitation = preview.data?.invitation;

  const blocker = !invitation
    ? null
    : invitation.accepted
      ? 'This invitation was already used.'
      : invitation.expired
        ? 'This invitation has expired. Ask for a new one.'
        : !invitation.matchesSignedInEmail
          ? `This invitation is for ${invitation.email}. Sign in with that address.`
          : null;

  return (
    <AuthShell title="Workspace invitation" subtitle="Join a team on Kinsopa.">
      {preview.error ? (
        <ErrorState message={errorMessage(preview.error, 'The invitation could not be loaded.')} />
      ) : !invitation ? (
        <LoadingBlock label="Loading invitation" />
      ) : (
        <Card>
          <CardBody className="space-y-4 text-sm">
            <p className="text-ink">
              Join <strong>{invitation.workspaceName}</strong> as{' '}
              {ROLE_LABELS[invitation.role as Role]}.
            </p>
            {blocker ? <InfoNote tone="warning">{blocker}</InfoNote> : null}
            <Button
              className="w-full"
              disabled={Boolean(blocker)}
              loading={accept.isPending}
              onClick={() => {
                if (!token) return;
                accept.mutate(token, {
                  onSuccess: (result) => {
                    setWorkspaceId(result.workspaceId);
                    toast.success('You joined the workspace.');
                    navigate('/app/home', { replace: true });
                  },
                  onError: (error) =>
                    toast.error(errorMessage(error, 'The invitation could not be accepted.')),
                });
              }}
            >
              Accept invitation
            </Button>
          </CardBody>
        </Card>
      )}
    </AuthShell>
  );
}
