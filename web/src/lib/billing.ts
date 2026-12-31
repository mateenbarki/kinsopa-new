import { useMutation } from '@tanstack/react-query';
import { withPolarLightTheme, type BillingInterval, type PlanKey } from '@kinsopa/shared';
import { useApi } from './queries';

/** Both calls answer with a Polar page to send the browser to. */
export function useCheckout() {
  const api = useApi();
  return useMutation({
    mutationFn: (input: { plan: PlanKey; interval: BillingInterval }) =>
      api<{ url: string }>('/v1/billing/checkout', { method: 'POST', body: input }),
    onSuccess: ({ url }) => window.location.assign(withPolarLightTheme(url)),
  });
}

export function useBillingPortal() {
  const api = useApi();
  return useMutation({
    mutationFn: () => api<{ url: string }>('/v1/billing/portal', { method: 'POST' }),
    onSuccess: ({ url }) => window.location.assign(withPolarLightTheme(url)),
  });
}
