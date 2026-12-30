import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { hasPermission } from '@kinsopa/shared';
import { Card, CardBody, CardHeader } from '../../../components/ui/Card';
import { Button } from '../../../components/ui/Button';
import { TextInput } from '../../../components/ui/Field';
import { EmptyState } from '../../../components/ui/Feedback';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { useToast } from '../../../components/ui/Toast';
import { useWorkspaceState } from '../../../lib/workspace';
import { useDeleteWorkspace, useRenameWorkspace } from '../../../lib/queries';
import { errorMessage } from '../../../lib/errors';

export function WorkspaceSettings() {
  const { workspace, workspaceId } = useWorkspaceState();
  const rename = useRenameWorkspace(workspaceId);
  const remove = useDeleteWorkspace(workspaceId);
  const toast = useToast();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    setName(workspace?.name ?? '');
  }, [workspace?.id, workspace?.name]);

  if (!workspace) {
    return <EmptyState title="No workspace yet" description="Create a workspace first." />;
  }

  const canRename = hasPermission(workspace.role, 'workspace:update');

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader title="Workspace" />
        <CardBody>
          <form
            className="space-y-3"
            onSubmit={(event) => {
              event.preventDefault();
              rename.mutate(name.trim(), {
                onSuccess: () => toast.success('Workspace renamed.'),
                onError: (error) =>
                  toast.error(errorMessage(error, 'The workspace could not be renamed.')),
              });
            }}
          >
            <TextInput
              label="Workspace name"
              value={name}
              maxLength={60}
              disabled={!canRename}
              hint={canRename ? undefined : 'Only owners and admins can rename a workspace.'}
              onChange={(event) => setName(event.target.value)}
            />
            <Button
              type="submit"
              size="sm"
              loading={rename.isPending}
              disabled={!canRename || name.trim().length < 2 || name.trim() === workspace.name}
            >
              Save name
            </Button>
          </form>
        </CardBody>
      </Card>

      {hasPermission(workspace.role, 'workspace:delete') ? (
        <Card>
          <CardHeader
            title="Delete workspace"
            description="Removes its posts, connected accounts and members."
          />
          <CardBody>
            <Button variant="danger" size="sm" onClick={() => setConfirming(true)}>
              Delete workspace
            </Button>
          </CardBody>
        </Card>
      ) : null}

      <ConfirmDialog
        open={confirming}
        title="Delete this workspace?"
        description="This cannot be undone. Posts already published stay on their platforms."
        confirmLabel="Delete workspace"
        typeToConfirm={workspace.name}
        busy={remove.isPending}
        onClose={() => setConfirming(false)}
        onConfirm={() =>
          remove.mutate(undefined, {
            onSuccess: () => {
              setConfirming(false);
              toast.success('Workspace deleted.');
              navigate('/app/home');
            },
            onError: (error) =>
              toast.error(errorMessage(error, 'The workspace could not be deleted.')),
          })
        }
      />
    </div>
  );
}
