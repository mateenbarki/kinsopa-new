import type { BillingInterval, PlanKey } from '@kinsopa/shared';
import { useAuthState } from './auth';

export function choosePlanPath(plan?: PlanKey, interval?: BillingInterval): string {
  return plan ? `/choose-plan?plan=${plan}&interval=${interval ?? 'month'}` : '/choose-plan';
}

export function signUpPath(next: string = choosePlanPath()): string {
  return `/sign-up?redirect_url=${encodeURIComponent(next)}`;
}

/** Where "Get started" goes: sign-up first, or straight on for signed-in visitors. */
export function useStartPath(): string {
  const { isSignedIn } = useAuthState();
  return isSignedIn ? '/app/home' : signUpPath();
}
