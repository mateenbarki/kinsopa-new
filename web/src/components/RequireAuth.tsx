import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { ErrorState, LoadingBlock } from './ui/Feedback';
import { useAuthState } from '../lib/auth';
import { useWorkspaceState } from '../lib/workspace';
import { errorMessage } from '../lib/errors';

/** Gate for signed-in routes. The API enforces access; this only picks the screen. */
export function RequireAuth() {
  const { isLoaded, isSignedIn } = useAuthState();
  const { me, error, refresh } = useWorkspaceState();
  const { pathname } = useLocation();

  if (!isLoaded) return <LoadingBlock label="Checking your session" />;
  if (!isSignedIn) {
    return <Navigate to={`/sign-in?redirect_url=${encodeURIComponent(pathname)}`} replace />;
  }
  if (!me) {
    return (
      <div className="mx-auto max-w-xl px-5 py-10">
        {error ? (
          <ErrorState
            message={errorMessage(error, 'Your account could not be loaded.')}
            onRetry={refresh}
          />
        ) : (
          <LoadingBlock label="Loading your workspaces" />
        )}
      </div>
    );
  }
  return <Outlet />;
}
