import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button } from '../../components/ui/Button';
import { useAuthState } from '../../lib/auth';
import { apiRequest } from '../../lib/api';
import { errorMessage } from '../../lib/errors';

/**
 * "Demo sign in (dev only)". The server decides whether the demo account exists
 * at all, so this renders nothing when the API has it switched off — which is
 * always the case in production.
 */
export function DemoSignIn({ returnPath }: { returnPath: string }) {
  const { signInDemo } = useAuthState();
  const navigate = useNavigate();
  const [demoEnabled, setDemoEnabled] = useState(false);
  const [demoError, setDemoError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);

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

  if (!demoEnabled) return null;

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
    <div className="mb-6 rounded-card border border-line bg-white p-5 text-center">
      <p className="text-[11px] font-bold uppercase tracking-[0.08em] text-deep-pink">Demo</p>
      <p className="mt-2 text-[15px] font-semibold text-ink">Look around without an account</p>
      <Button
        variant="primary"
        size="nav"
        loading={starting}
        onClick={() => void startDemo()}
        className="mt-4 w-full"
      >
        Demo sign in (dev only)
      </Button>
      <p className="mt-2.5 text-[13px] leading-5 text-muted">
        A test account with dummy data. No billing, no admin rights and nothing is published.
      </p>
      {demoError ? (
        <p role="alert" className="mt-2 text-[13px] text-[#a3231f]">
          {demoError}
        </p>
      ) : null}
    </div>
  );
}
