import { Link, Navigate } from 'react-router-dom';
import { SignUp } from '@clerk/react';
import { AuthShell, NotAvailableCard } from './AuthShell';
import { DemoSignIn } from './DemoSignIn';
import { useAuthState } from '../../lib/auth';
import { useReturnPath } from '../../lib/returnPath';

export function SignUpPage() {
  const { configured, isSignedIn, isLoaded } = useAuthState();
  const returnPath = useReturnPath('/choose-plan');

  if (configured && isLoaded && isSignedIn) {
    return <Navigate to={returnPath} replace />;
  }

  return (
    <AuthShell
      title="Create your account"
      subtitle="Then pick your plan."
      footer={
        <>
          Already have an account?{' '}
          <Link to="/sign-in" className="font-medium text-deep-pink hover:underline">
            Sign in
          </Link>
        </>
      }
    >
      <DemoSignIn returnPath={returnPath} />

      {configured ? (
        <div className="flex justify-center">
          <SignUp
            routing="path"
            path="/sign-up"
            signInUrl="/sign-in"
            forceRedirectUrl={returnPath}
            appearance={{
              variables: { colorPrimary: '#B82567', borderRadius: '999px' },
            }}
          />
        </div>
      ) : (
        <NotAvailableCard />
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
