import { Link, Navigate } from 'react-router-dom';
import { SignUp } from '@clerk/react';
import { AuthShell, NotAvailableCard } from './AuthShell';
import { useAuthState } from '../../lib/auth';
import { useReturnPath } from '../../lib/returnPath';

export function SignUpPage() {
  const { configured, isSignedIn, isLoaded } = useAuthState();
  const returnPath = useReturnPath('/onboarding');

  if (configured && isLoaded && isSignedIn) {
    return <Navigate to={returnPath} replace />;
  }

  return (
    <AuthShell
      title="Create your workspace"
      subtitle="Free to start. 1 workspace, 3 accounts, 10 publishes a month."
      footer={
        <>
          Already have an account?{' '}
          <Link to="/sign-in" className="font-medium text-deep-green hover:underline">
            Sign in
          </Link>
        </>
      }
    >
      {configured ? (
        <div className="flex justify-center">
          <SignUp
            routing="path"
            path="/sign-up"
            signInUrl="/sign-in"
            fallbackRedirectUrl="/onboarding"
            appearance={{
              variables: { colorPrimary: '#0F6B4A', borderRadius: '8px' },
            }}
          />
        </div>
      ) : (
        <NotAvailableCard
          title="Sign up is not available yet"
          reason="Clerk is not configured on this deployment, so accounts cannot be created. Add the Clerk keys and sign-up will appear here."
          configuration={[
            'VITE_CLERK_PUBLISHABLE_KEY (web)',
            'CLERK_SECRET_KEY (api)',
            'CLERK_WEBHOOK_SECRET (api)',
          ]}
        />
      )}
      <p className="mt-4 text-center text-[12px] leading-5 text-muted">
        By continuing you agree to our{' '}
        <Link to="/terms" className="underline">
          terms
        </Link>{' '}
        and{' '}
        <Link to="/privacy" className="underline">
          privacy policy
        </Link>
        .
      </p>
    </AuthShell>
  );
}
