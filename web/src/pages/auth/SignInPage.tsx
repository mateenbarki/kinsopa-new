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

  return (
    <AuthShell
      title="Welcome back"
      subtitle="Sign in to Kinsopa."
      footer={
        <>
          New here?{' '}
          <Link to="/sign-up" className="font-medium text-deep-pink hover:underline">
            Create an account
          </Link>
        </>
      }
    >
      <DemoSignIn returnPath={returnPath} />

      {configured ? (
        <div className="flex justify-center">
          <SignIn
            routing="path"
            path="/sign-in"
            signUpUrl="/sign-up"
            fallbackRedirectUrl="/app/home"
            appearance={{
              variables: { colorPrimary: '#F72D6B', borderRadius: '999px' },
            }}
          />
        </div>
      ) : (
        <NotAvailableCard />
      )}
    </AuthShell>
  );
}
