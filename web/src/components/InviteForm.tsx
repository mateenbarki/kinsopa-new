import { useState } from 'react';
import { ROLE_DESCRIPTIONS, ROLE_LABELS, canAssignRole, type Role } from '@kinsopa/shared';
import { Card, CardBody, CardHeader } from './ui/Card';
import { Button } from './ui/Button';
import { Select, TextInput } from './ui/Field';
import { InfoNote } from './ui/Feedback';
import { useToast } from './ui/Toast';
import { useInvitations, useInviteMember, useRevokeInvitation } from '../lib/queries';
import { errorMessage } from '../lib/errors';

type InviteRole = Exclude<Role, 'owner'>;

const ROLES: InviteRole[] = ['admin', 'editor', 'viewer'];

export function InviteForm({ workspaceId, actorRole }: { workspaceId: string; actorRole: Role }) {
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<InviteRole>('editor');
  const [link, setLink] = useState<string | null>(null);
  const invite = useInviteMember(workspaceId);
  const invitations = useInvitations(workspaceId);
  const revoke = useRevokeInvitation(workspaceId);
  const toast = useToast();

  const pending = invitations.data?.invitations.filter((item) => !item.acceptedAt) ?? [];

  return (
    <Card>
      <CardHeader
        title="Invite someone"
        description="Kinsopa does not send email yet. Copy the link and share it yourself."
      />
      <CardBody className="space-y-3">
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            invite.mutate(
              { email: email.trim(), role },
              {
                onSuccess: (result) => {
                  setEmail('');
                  setLink(result.invitation.inviteUrl ?? null);
                },
                onError: (error) =>
                  toast.error(errorMessage(error, 'The invitation could not be created.')),
              },
            );
          }}
        >
          <TextInput
            label="Email"
            type="email"
            required
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
          <Select
            label="Role"
            value={role}
            hint={ROLE_DESCRIPTIONS[role]}
            onChange={(event) => setRole(event.target.value as InviteRole)}
          >
            {ROLES.filter((item) => canAssignRole(actorRole, item)).map((item) => (
              <option key={item} value={item}>
                {ROLE_LABELS[item]}
              </option>
            ))}
          </Select>
          <Button type="submit" size="sm" loading={invite.isPending} disabled={!email.trim()}>
            Create invite link
          </Button>
        </form>

        {link ? (
          <InfoNote tone="success">
            <p>Shown once. Copy it now:</p>
            <p className="mt-1 break-all font-mono text-[12px]">{link}</p>
          </InfoNote>
        ) : null}

        {invitations.error ? (
          <InfoNote tone="warning">
            {errorMessage(invitations.error, 'Pending invitations could not be loaded.')}
          </InfoNote>
        ) : null}

        {pending.map((item) => (
          <div
            key={item.id}
            className="flex items-center justify-between gap-2 border-t border-line pt-2.5 text-[13px]"
          >
            <span className="truncate text-muted">
              {item.email} · {ROLE_LABELS[item.role]} · expires{' '}
              {new Date(item.expiresAt).toLocaleDateString()}
            </span>
            <Button
              variant="ghost"
              size="sm"
              disabled={revoke.isPending}
              onClick={() =>
                revoke.mutate(item.id, {
                  onError: (error) =>
                    toast.error(errorMessage(error, 'The invitation could not be revoked.')),
                })
              }
            >
              Revoke
            </Button>
          </div>
        ))}
      </CardBody>
    </Card>
  );
}
