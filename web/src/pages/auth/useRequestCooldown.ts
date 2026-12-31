import { useCallback, useEffect, useState } from 'react';

/** How long a code or reset request stays blocked after one was sent. */
export const REQUEST_COOLDOWN_SECONDS = 60;

const STORAGE_PREFIX = 'kinsopa:request-cooldown:';

/**
 * Stops someone asking for the same email code or password reset again and
 * again: after a send, requests stay blocked for a minute and the caller shows
 * the remaining seconds. The deadline is kept in sessionStorage so the countdown
 * survives a reload or a step change instead of silently starting over.
 */
export function useRequestCooldown(key: string) {
  const [remaining, setRemaining] = useState(() => secondsLeft(key));
  const active = remaining > 0;

  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setRemaining(secondsLeft(key)), 250);
    return () => window.clearInterval(timer);
  }, [active, key]);

  const start = useCallback(() => {
    const deadline = Date.now() + REQUEST_COOLDOWN_SECONDS * 1000;
    try {
      window.sessionStorage.setItem(STORAGE_PREFIX + key, String(deadline));
    } catch {
      // Storage can be unavailable; the countdown then lives in this page only.
    }
    setRemaining(REQUEST_COOLDOWN_SECONDS);
  }, [key]);

  return { remaining, blocked: active, start };
}

function secondsLeft(key: string): number {
  try {
    const deadline = Number(window.sessionStorage.getItem(STORAGE_PREFIX + key));
    if (!Number.isFinite(deadline)) return 0;
    return Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
  } catch {
    return 0;
  }
}
