import { useState } from 'react';
import {
  ROLE_DESCRIPTIONS,
  ROLE_LABELS,
  canAssignRole,
  hasPermission,
  type Role,
} from '@kinsopa/shared';
import { Card, CardBody, CardHeader } from '../../../components/ui/Card';
import { Button } from '../../../components/ui/Button';
import { EmptyState, ErrorState, InfoNote, LoadingBlock } from '../../../components/ui/Feedback';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { InviteForm } from '../../../components/InviteForm';
import { useToast } from '../../../components/ui/Toast';
import { useWorkspaceState } from '../../../lib/workspace';
import { useMembers, useRemoveMember, useUpdateMemberRole } from '../../../lib/queries';
import { errorMessage } from '../../../lib/errors';

const ASSIGNABLE: Exclude<Role, 'owner'>[] = ['admin', 'editor', 'viewer'];

export function MembersSettings() {
  const { workspace, workspaceId, me } = useWorkspaceState();
  const members = useMembers(workspaceId);
  const updateRole = useUpdateMemberRole(workspaceId);
  const remove = useRemoveMember(workspaceId);
  const toast = useToast();
  const [removing, setRemoving] = useState<{ userId: string; email: string } | null>(null);

  if (!workspace || !workspaceId) {
    return <EmptyState title="No workspace yet" description="Create a workspace first." />;
  }
  if (members.error) {
    return (
      <ErrorState
        message={errorMessage(members.error, 'Members could not be loaded.')}
        onRetry={() => void members.refetch()}
      />
    );
  }
  if (!members.data) return <LoadingBlock label="Loading members" />;

  const canManage = hasPermission(workspace.role, 'member:manage');

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader title="Members" />
        <CardBody>
          <ul className="divide-y divide-line">
            {members.data.members.map((member) => {
              const editable =
                canManage &&
                member.userId !== me?.user.id &&
                canAssignRole(workspace.role, member.role);
              return (
                <li
                  key={member.userId}
                  className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-[13px]"
                >
                  <span className="min-w-0">
                    <span className="block truncate font-medium text-ink">
                      {member.name ?? member.email}
                    </span>
                    <span className="block truncate text-muted">{member.email}</span>
                  </span>
                  {editable ? (
                    <span className="flex items-center gap-2">
                      <select
                        aria-label={`Role for ${member.email}`}
                        className="rounded-control border border-line bg-surface px-2 py-1.5"
                        value={member.role}
                        disabled={updateRole.isPending}
                        onChange={(event) =>
                          updateRole.mutate(
                            {
                              userId: member.userId,
                              role: event.target.value as Exclude<Role, 'owner'>,
                            },
                            {
                              onSuccess: () => toast.success('Role updated.'),
                              onError: (error) =>
                                toast.error(errorMessage(error, 'The role could not be changed.')),
                            },
                          )
                        }
                      >
                        {ASSIGNABLE.filter((role) => canAssignRole(workspace.role, role)).map(
                          (role) => (
                            <option key={role} value={role}>
                              {ROLE_LABELS[role]}
                            </option>
                          ),
                        )}
                      </select>
                      <Button variant="ghost" size="sm" onClick={() => setRemoving(member)}>
                        Remove
                      </Button>
                    </span>
                  ) : (
                    <span className="text-muted">{ROLE_LABELS[member.role]}</span>
                  )}
                </li>
              );
            })}
          </ul>
        </CardBody>
      </Card>

      {canManage ? (
        <InviteForm workspaceId={workspaceId} actorRole={workspace.role} />
      ) : (
        <InfoNote>{ROLE_DESCRIPTIONS[workspace.role]} Only owners and admins can invite.</InfoNote>
      )}

      <ConfirmDialog
        open={removing !== null}
        title="Remove member?"
        description={`${removing?.email ?? ''} loses access to this workspace.`}
        confirmLabel="Remove"
        busy={remove.isPending}
        onClose={() => setRemoving(null)}
        onConfirm={() => {
          if (!removing) return;
          remove.mutate(removing.userId, {
            onSuccess: () => {
              toast.success('Member removed.');
              setRemoving(null);
            },
            onError: (error) =>
              toast.error(errorMessage(error, 'The member could not be removed.')),
          });
        }}
      />
    </div>
  );
}
