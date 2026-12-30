import { useEffect, useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { SignIn } from '@clerk/react';
import { AuthShell, NotAvailableCard } from './AuthShell';
import { Button } from '../../components/ui/Button';
import { useAuthState } from '../../lib/auth';
import { useReturnPath } from '../../lib/returnPath';
import { apiRequest } from '../../lib/api';
import { errorMessage } from '../../lib/errors';

export function SignInPage() {
  const { configured, isSignedIn, isLoaded, signInDemo } = useAuthState();
  const returnPath = useReturnPath('/app/home');
  const navigate = useNavigate();
  const [demoEnabled, setDemoEnabled] = useState(false);
  const [demoError, setDemoError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);

  // The server decides whether the demo account exists at all.
  useEffect(() => {
    let active = true;
    apiRequest<{ enabled: boolean }>('/v1/demo')
      .then((result) => {
        if (active) setDemoEnabled(result.enabled);
      })
      .catch(() => {
        if (active) setDemoEnabled(false);
      });
    return () => {
      active = false;
    };
  }, []);

  if (configured && isLoaded && isSignedIn) {
    return <Navigate to={returnPath} replace />;
  }

  const startDemo = async () => {
    setStarting(true);
    setDemoError(null);
    try {
      await signInDemo();
      navigate(returnPath, { replace: true });
    } catch (error) {
      setDemoError(errorMessage(error, 'The demo account could not open.'));
      setStarting(false);
    }
  };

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

      {demoEnabled ? (
        <div className="mt-6 border-t border-[#E7E8EC] pt-6 text-center">
          <Button
            variant="secondary"
            size="nav"
            loading={starting}
            onClick={() => void startDemo()}
            className="font-bold"
          >
            Demo sign in (dev only)
          </Button>
          <p className="mt-2.5 text-[13px] leading-5 text-[#5B6170]">
            A test account with dummy data. No billing, no admin rights and nothing is published.
          </p>
          {demoError ? (
            <p role="alert" className="mt-2 text-[13px] text-[#a3231f]">
              {demoError}
            </p>
          ) : null}
        </div>
      ) : null}
    </AuthShell>
  );
}
