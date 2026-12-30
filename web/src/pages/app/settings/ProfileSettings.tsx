import { useClerk } from '@clerk/react';
import { Card, CardBody, CardHeader } from '../../../components/ui/Card';
import { Button } from '../../../components/ui/Button';
import { useAuthState } from '../../../lib/auth';

export function ProfileSettings() {
  const { user } = useAuthState();
  const clerk = useClerk();

  return (
    <Card>
      <CardHeader title="Profile" description="Your name, email and password are managed by Clerk." />
      <CardBody className="space-y-3 text-sm">
        <p className="font-medium text-ink">{user?.name ?? 'No name set'}</p>
        <p className="text-muted">{user?.email}</p>
        <Button variant="secondary" size="sm" onClick={() => clerk.openUserProfile()}>
          Manage profile
        </Button>
      </CardBody>
    </Card>
  );
}
