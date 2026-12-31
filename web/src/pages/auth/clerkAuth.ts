import { useCallback } from 'react';
import { useNavigate } from 'react-router-dom';

/** Clerk hands back a decorated URL, which may point off-site for cookie refresh. */
type DecorateUrl = (url: string) => string;

/**
 * Where Clerk should land the browser once a session exists. Used by the
 * finalize step of every custom flow, so the invite/redirect target survives.
 */
export function useAuthDestination(returnPath: string) {
  const navigate = useNavigate();

  return useCallback(
    ({ decorateUrl }: { decorateUrl: DecorateUrl }) => {
      const destination = decorateUrl(returnPath);
      if (destination.startsWith('http')) {
        window.location.href = destination;
        return;
      }
      navigate(destination, { replace: true });
    },
    [navigate, returnPath],
  );
}

/** Clerk's user-facing text, with a fallback when the error carries none. */
export function authErrorMessage(error: { longMessage?: string; message?: string } | null, fallback: string) {
  return error?.longMessage ?? error?.message ?? fallback;
}
