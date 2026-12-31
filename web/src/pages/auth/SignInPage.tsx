import { Link, Navigate, useLocation } from 'react-router-dom';
import { SignIn } from '@clerk/react';
import { AuthShell, NotAvailableCard } from './AuthShell';
import { DemoSignIn } from './DemoSignIn';
import { authAppearanceFor } from './clerkAppearance';
import { useAuthState } from '../../lib/auth';
import { useReturnPath } from '../../lib/returnPath';

export function SignInPage() {
  const { configured, isSignedIn, isLoaded } = useAuthState();
  const returnPath = useReturnPath('/app/home');
  const { pathname } = useLocation();

  if (configured && isLoaded && isSignedIn) {
    return <Navigate to={returnPath} replace />;
  }

  return (
    <AuthShell
      mode="sign-in"
      title="Sign in to Kinsopa"
      footer={
        configured ? (
          <p>
            Don&apos;t have an account?{' '}
            <Link to="/sign-up" className="font-semibold text-deep-pink hover:underline">
              Sign up
            </Link>
          </p>
        ) : null
      }
    >
      <DemoSignIn returnPath={returnPath} />

      {configured ? (
        <SignIn
          routing="path"
          path="/sign-in"
          signUpUrl="/sign-up"
          fallbackRedirectUrl="/app/home"
          appearance={authAppearanceFor({ hideHeader: pathname === '/sign-in' })}
        />
      ) : (
        <NotAvailableCard />
      )}
    </AuthShell>
  );
}
