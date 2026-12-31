import { Link, Navigate, useLocation } from 'react-router-dom';
import { AuthShell, NotAvailableCard } from './AuthShell';
import { ClerkSignUpForm } from './ClerkSignUpForm';
import { SsoCallback } from './SsoCallback';
import { DemoSignIn } from './DemoSignIn';
import { useAuthState } from '../../lib/auth';
import { useReturnPath } from '../../lib/returnPath';

export function SignUpPage() {
  const { configured, isSignedIn, isLoaded } = useAuthState();
  const returnPath = useReturnPath('/choose-plan');
  const { pathname } = useLocation();
  const isCallback = pathname.startsWith('/sign-up/sso-callback');

  if (configured && isLoaded && isSignedIn) {
    return <Navigate to={returnPath} replace />;
  }

  return (
    <AuthShell
      mode={isCallback ? undefined : 'sign-up'}
      title={isCallback ? 'Finishing sign up' : 'Create your free account'}
      footer={
        isCallback ? null : (
          <>
            <p>
              Already have an account?{' '}
              <Link to="/sign-in" className="font-semibold text-deep-pink hover:underline">
                Sign in
              </Link>
            </p>
            {/* Clerk's own footer carries this notice; we print it ourselves. */}
            <p className="text-[13px] leading-6">
              By continuing you agree to our{' '}
              <Link to="/terms" className="underline transition-colors hover:text-rose">
                terms
              </Link>{' '}
              and{' '}
              <Link to="/privacy" className="underline transition-colors hover:text-rose">
                privacy policy
              </Link>
              .
            </p>
          </>
        )
      }
    >
      {isCallback ? (
        configured ? <SsoCallback returnPath={returnPath} /> : <NotAvailableCard />
      ) : (
        <>
          <DemoSignIn returnPath={returnPath} />
          {configured ? <ClerkSignUpForm returnPath={returnPath} /> : <NotAvailableCard />}
        </>
      )}
    </AuthShell>
  );
}
