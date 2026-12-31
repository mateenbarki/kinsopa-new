import { Link, Navigate, useLocation } from 'react-router-dom';
import { SignUp } from '@clerk/react';
import { AuthShell, NotAvailableCard } from './AuthShell';
import { DemoSignIn } from './DemoSignIn';
import { authAppearanceFor } from './clerkAppearance';
import { useAuthState } from '../../lib/auth';
import { useReturnPath } from '../../lib/returnPath';

export function SignUpPage() {
  const { configured, isSignedIn, isLoaded } = useAuthState();
  const returnPath = useReturnPath('/choose-plan');
  const { pathname } = useLocation();

  if (configured && isLoaded && isSignedIn) {
    return <Navigate to={returnPath} replace />;
  }

  return (
    <AuthShell
      mode="sign-up"
      title="Create your free account"
      footer={
        <>
          <p>
            Already have an account?{' '}
            <Link to="/sign-in" className="font-semibold text-deep-pink hover:underline">
              Sign in
            </Link>
          </p>
          {/* Clerk's own footer carries this notice; it is hidden in our appearance. */}
          <p className="text-[13px] leading-6">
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
        </>
      }
    >
      <DemoSignIn returnPath={returnPath} />

      {configured ? (
        <SignUp
          routing="path"
          path="/sign-up"
          signInUrl="/sign-in"
          forceRedirectUrl={returnPath}
          appearance={authAppearanceFor({ hideHeader: pathname === '/sign-up' })}
        />
      ) : (
        <NotAvailableCard />
      )}
    </AuthShell>
  );
}
