import { useState } from 'react';
import type { SocialAccountDTO } from '@kinsopa/shared';
import { Card, CardBody, CardHeader } from './ui/Card';
import { Button } from './ui/Button';
import { TextInput } from './ui/Field';
import { useToast } from './ui/Toast';
import { useCreateAccountGroup, useDeleteAccountGroup } from '../lib/queries';
import { errorMessage } from '../lib/errors';

export function AccountGroups({
  workspaceId,
  accounts,
  groups,
  canManage,
}: {
  workspaceId: string;
  accounts: SocialAccountDTO[];
  groups: { id: string; name: string; accountIds: string[] }[];
  canManage: boolean;
}) {
  const [name, setName] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const create = useCreateAccountGroup(workspaceId);
  const remove = useDeleteAccountGroup(workspaceId);
  const toast = useToast();

  return (
    <Card>
      <CardHeader title="Account groups" description="Pick several accounts at once when posting." />
      <CardBody className="space-y-3 text-[13px]">
        {groups.length === 0 ? <p className="text-muted">No groups yet.</p> : null}
        {groups.map((group) => (
          <div key={group.id} className="flex items-center justify-between gap-2">
            <span className="text-ink">
              {group.name} · {group.accountIds.length} accounts
            </span>
            {canManage ? (
              <Button
                variant="ghost"
                size="sm"
                disabled={remove.isPending}
                onClick={() =>
                  remove.mutate(group.id, {
                    onError: (error) =>
                      toast.error(errorMessage(error, 'The group could not be deleted.')),
                  })
                }
              >
                Delete
              </Button>
            ) : null}
          </div>
        ))}

        {canManage && accounts.length > 0 ? (
          <form
            className="space-y-3 border-t border-line pt-3"
            onSubmit={(event) => {
              event.preventDefault();
              create.mutate(
                { name: name.trim(), accountIds: selected },
                {
                  onSuccess: () => {
                    setName('');
                    setSelected([]);
                  },
                  onError: (error) =>
                    toast.error(errorMessage(error, 'The group could not be created.')),
                },
              );
            }}
          >
            <TextInput
              label="Group name"
              value={name}
              maxLength={40}
              onChange={(event) => setName(event.target.value)}
            />
            <fieldset className="flex flex-wrap gap-3">
              <legend className="sr-only">Accounts in the group</legend>
              {accounts.map((account) => (
                <label
                  key={account.id}
                  className="flex cursor-pointer items-center gap-1.5 rounded-control px-1.5 py-0.5 transition-colors hover:bg-soft"
                >
                  <input
                    type="checkbox"
                    checked={selected.includes(account.id)}
                    onChange={(event) =>
                      setSelected((current) =>
                        event.target.checked
                          ? [...current, account.id]
                          : current.filter((id) => id !== account.id),
                      )
                    }
                  />
                  {account.displayName}
                </label>
              ))}
            </fieldset>
            <Button
              type="submit"
              size="sm"
              loading={create.isPending}
              disabled={name.trim().length < 2 || selected.length === 0}
            >
              Create group
            </Button>
          </form>
        ) : null}
        {accounts.length === 0 ? (
          <p className="text-muted">Connect an account to make your first group.</p>
        ) : null}
      </CardBody>
    </Card>
  );
}
