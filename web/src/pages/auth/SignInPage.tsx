import { Link, Navigate, useLocation } from 'react-router-dom';
import { AuthShell, NotAvailableCard } from './AuthShell';
import { ClerkSignInForm } from './ClerkSignInForm';
import { SsoCallback } from './SsoCallback';
import { DemoSignIn } from './DemoSignIn';
import { useAuthState } from '../../lib/auth';
import { useReturnPath } from '../../lib/returnPath';

export function SignInPage() {
  const { configured, isSignedIn, isLoaded } = useAuthState();
  const returnPath = useReturnPath('/app/home');
  const { pathname } = useLocation();
  const isCallback = pathname.startsWith('/sign-in/sso-callback');

  if (configured && isLoaded && isSignedIn) {
    return <Navigate to={returnPath} replace />;
  }

  return (
    <AuthShell
      mode={isCallback ? undefined : 'sign-in'}
      title={isCallback ? 'Finishing sign in' : 'Sign in to Kinsopa'}
      footer={
        configured && !isCallback ? (
          <p>
            Don&apos;t have an account?{' '}
            <Link to="/sign-up" className="font-semibold text-deep-pink hover:underline">
              Sign up
            </Link>
          </p>
        ) : null
      }
    >
      {isCallback ? (
        configured ? <SsoCallback returnPath={returnPath} /> : <NotAvailableCard />
      ) : (
        <>
          <DemoSignIn returnPath={returnPath} />
          {configured ? <ClerkSignInForm returnPath={returnPath} /> : <NotAvailableCard />}
        </>
      )}
    </AuthShell>
  );
}
