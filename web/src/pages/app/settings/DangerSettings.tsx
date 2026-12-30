import { useState } from 'react';
import { Card, CardBody, CardHeader } from '../../../components/ui/Card';
import { Button } from '../../../components/ui/Button';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { useToast } from '../../../components/ui/Toast';
import { useAuthState } from '../../../lib/auth';
import { useDeleteAccount } from '../../../lib/queries';
import { errorMessage } from '../../../lib/errors';

export function DangerSettings() {
  const { signOut } = useAuthState();
  const remove = useDeleteAccount();
  const toast = useToast();
  const [confirming, setConfirming] = useState(false);

  return (
    <Card>
      <CardHeader
        title="Delete account and data"
        description="Deletes your sign-in, the workspaces you own, their posts and stored account access."
      />
      <CardBody>
        <Button variant="danger" size="sm" onClick={() => setConfirming(true)}>
          Delete my account
        </Button>
      </CardBody>
      <ConfirmDialog
        open={confirming}
        title="Delete your account?"
        description="This cannot be undone. Posts already published stay on their platforms."
        confirmLabel="Delete account"
        typeToConfirm="DELETE"
        busy={remove.isPending}
        onClose={() => setConfirming(false)}
        onConfirm={() =>
          remove.mutate('DELETE', {
            onSuccess: () => {
              window.localStorage.clear();
              void signOut().finally(() => window.location.assign('/'));
            },
            onError: (error) =>
              toast.error(errorMessage(error, 'Your account could not be deleted.')),
          })
        }
      />
    </Card>
  );
}
