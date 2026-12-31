import { Link, Navigate } from 'react-router-dom';
import { SignIn } from '@clerk/react';
import { AuthShell, NotAvailableCard } from './AuthShell';
import { DemoSignIn } from './DemoSignIn';
import { useAuthState } from '../../lib/auth';
import { useReturnPath } from '../../lib/returnPath';

export function SignInPage() {
  const { configured, isSignedIn, isLoaded } = useAuthState();
  const returnPath = useReturnPath('/app/home');

  if (configured && isLoaded && isSignedIn) {
    return <Navigate to={returnPath} replace />;
  }

  // Clerk's card brings its own heading and "Create an account" link, so ours
  // only appear when Clerk is not configured.
  const heading = configured
    ? {}
    : {
        title: 'Welcome back',
        subtitle: 'Sign in to Kinsopa.',
        footer: (
          <>
            New here?{' '}
            <Link to="/sign-up" className="font-medium text-deep-pink hover:underline">
              Create an account
            </Link>
          </>
        ),
      };

  return (
    <AuthShell {...heading}>
      <DemoSignIn returnPath={returnPath} />

      {configured ? (
        <div className="flex justify-center">
          <SignIn
            routing="path"
            path="/sign-in"
            signUpUrl="/sign-up"
            fallbackRedirectUrl="/app/home"
            appearance={{
              variables: { colorPrimary: '#F72D6B', borderRadius: '12px' },
              elements: { card: { boxShadow: '0 20px 40px rgba(31, 36, 51, 0.06)' } },
            }}
          />
        </div>
      ) : (
        <NotAvailableCard />
      )}
    </AuthShell>
  );
}
