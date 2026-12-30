import { Link, Navigate } from 'react-router-dom';
import { SignIn } from '@clerk/react';
import { AuthShell, NotAvailableCard } from './AuthShell';
import { useAuthState } from '../../lib/auth';
import { useReturnPath } from '../../lib/returnPath';

export function SignInPage() {
  const { configured, isSignedIn, isLoaded } = useAuthState();
  const returnPath = useReturnPath('/app/home');

  if (configured && isLoaded && isSignedIn) {
    return <Navigate to={returnPath} replace />;
  }

  return (
    <AuthShell
      title="Welcome back"
      subtitle="Sign in to your Kinsopa workspace."
      footer={
        <>
          New here?{' '}
          <Link to="/sign-up" className="font-medium text-deep-green hover:underline">
            Create an account
          </Link>
        </>
      }
    >
      {configured ? (
        <div className="flex justify-center">
          <SignIn
            routing="path"
            path="/sign-in"
            signUpUrl="/sign-up"
            fallbackRedirectUrl="/app/home"
            appearance={{
              variables: { colorPrimary: '#0F6B4A', borderRadius: '8px' },
            }}
          />
        </div>
      ) : (
        <NotAvailableCard
          title="Sign in is not available yet"
          reason="Clerk is not configured on this deployment, so there is no way to sign in safely. Add the Clerk keys and sign-in will appear here."
          configuration={[
            'VITE_CLERK_PUBLISHABLE_KEY (web)',
            'CLERK_SECRET_KEY (api)',
            'CLERK_WEBHOOK_SECRET (api)',
          ]}
        />
      )}
    </AuthShell>
  );
}
