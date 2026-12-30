import { useEffect, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { Logo } from '../components/Logo';
import { ButtonLink } from '../components/ui/Button';
import { Spinner } from '../components/ui/Feedback';
import { useWorkspaceState } from '../lib/workspace';

/**
 * Coming back from checkout is not proof of payment, so this waits until the
 * verified webhook has unlocked the account.
 */
export function BillingReturnPage() {
  const { me, refresh } = useWorkspaceState();
  const [slow, setSlow] = useState(false);
  const active = me?.subscription.active ?? false;

  useEffect(() => {
    if (active) return;
    const poll = window.setInterval(refresh, 3000);
    const giveUp = window.setTimeout(() => setSlow(true), 45_000);
    return () => {
      window.clearInterval(poll);
      window.clearTimeout(giveUp);
    };
  }, [active, refresh]);

  if (active) return <Navigate to={me!.workspaces.length ? '/app/home' : '/onboarding'} replace />;

  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-5 px-5 text-center">
      <Logo />
      <Spinner label="Confirming your payment" />
      {slow ? (
        <>
          <p className="max-w-sm text-sm text-muted">This is taking longer than usual. You can check again from Billing.</p>
          <ButtonLink to="/app/settings/billing">Go to billing</ButtonLink>
        </>
      ) : null}
    </main>
  );
}
