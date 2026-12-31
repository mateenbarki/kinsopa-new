import { HandleSSOCallback } from '@clerk/react';
import { useNavigate } from 'react-router-dom';
import { useAuthDestination } from './clerkAuth';

/**
 * The page Clerk returns to after a social provider. It finishes the hand-off,
 * then sends the browser on to the app or back to the forms when the account
 * still needs something.
 */
export function SsoCallback({ returnPath }: { returnPath: string }) {
  const navigate = useNavigate();
  const destination = useAuthDestination(returnPath);

  return (
    <div className="py-6 text-center text-[15px] text-muted">
      <p>Signing you in…</p>
      <HandleSSOCallback
        navigateToApp={destination}
        navigateToSignIn={() => navigate('/sign-in', { replace: true })}
        navigateToSignUp={() => navigate('/sign-up', { replace: true })}
      />
    </div>
  );
}
