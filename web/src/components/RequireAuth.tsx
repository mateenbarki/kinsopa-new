import { useEffect, useState } from 'react';
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { ErrorState, LoadingBlock } from './ui/Feedback';
import { useAuthState } from '../lib/auth';
import { useWorkspaceState } from '../lib/workspace';
import { errorMessage } from '../lib/errors';

/**
 * A first load that has not answered in this long is reported as a failure with a
 * retry, so a stuck request can never leave someone on a spinner for good.
 */
const SLOW_MS = 10_000;

/** Gate for signed-in routes. The API enforces access; this only picks the screen. */
export function RequireAuth() {
  const { isLoaded, isSignedIn } = useAuthState();
  const { me, error, refresh } = useWorkspaceState();
  const { pathname } = useLocation();
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    if (me || error) {
      setSlow(false);
      return;
    }
    const timer = window.setTimeout(() => setSlow(true), SLOW_MS);
    return () => window.clearTimeout(timer);
  }, [me, error]);

  if (!isLoaded) return <LoadingBlock label="Checking your session" />;
  if (!isSignedIn) {
    return <Navigate to={`/sign-in?redirect_url=${encodeURIComponent(pathname)}`} replace />;
  }
  if (me) return <Outlet />;

  if (error || slow) {
    return (
      <div className="mx-auto max-w-xl px-5 py-10">
        <ErrorState
          message={
            error
              ? errorMessage(error, 'Your account could not be loaded.')
              : 'Your workspaces took too long to load. Check your connection and try again.'
          }
          onRetry={() => {
            setSlow(false);
            refresh();
          }}
        />
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-xl px-5 py-10">
      <LoadingBlock label="Loading your workspaces" />
    </div>
  );
}
