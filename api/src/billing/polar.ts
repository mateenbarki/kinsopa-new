/**
 * Polar over its REST API (the official SDK needs a newer Node than we run).
 * https://polar.sh/docs/features/checkout/session
 */
import { Webhook } from 'svix';
import { withPolarLightTheme, type BillingInterval, type PlanKey } from '@kinsopa/shared';
import { env } from '../env.js';

const API = env.POLAR_SERVER === 'production' ? 'https://api.polar.sh' : 'https://sandbox-api.polar.sh';

const PRODUCTS: Record<PlanKey, Record<BillingInterval, string | undefined>> = {
  creator: { month: env.POLAR_PRODUCT_CREATOR_MONTHLY, year: env.POLAR_PRODUCT_CREATOR_YEARLY },
  agency: { month: env.POLAR_PRODUCT_AGENCY_MONTHLY, year: env.POLAR_PRODUCT_AGENCY_YEARLY },
};

export function productId(plan: PlanKey, interval: BillingInterval): string | undefined {
  return PRODUCTS[plan][interval];
}

export function planForProduct(id: string): PlanKey | undefined {
  return (Object.keys(PRODUCTS) as PlanKey[]).find((plan) => Object.values(PRODUCTS[plan]).includes(id));
}

/** Names of the settings an admin still has to add before checkout can open. */
export function missingBillingSettings(): string[] {
  const names = [
    'POLAR_ACCESS_TOKEN',
    'POLAR_WEBHOOK_SECRET',
    'POLAR_PRODUCT_CREATOR_MONTHLY',
    'POLAR_PRODUCT_CREATOR_YEARLY',
    'POLAR_PRODUCT_AGENCY_MONTHLY',
    'POLAR_PRODUCT_AGENCY_YEARLY',
  ] as const;
  return names.filter((name) => !env[name]);
}

async function call<T>(method: 'POST' | 'DELETE', path: string, body?: object): Promise<T> {
  const response = await fetch(`${API}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${env.POLAR_ACCESS_TOKEN}`,
      'polar-version': '2026-10',
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`Polar ${method} ${path} answered ${response.status}`);
  return (await response.json()) as T;
}

export async function createCheckout(input: {
  productId: string;
  userId: string;
  email: string;
  successUrl: string;
}): Promise<string> {
  const checkout = await call<{ url: string }>('POST', '/v1/checkouts/', {
    products: [input.productId],
    external_customer_id: input.userId,
    customer_email: input.email,
    success_url: input.successUrl,
  });
  return withPolarLightTheme(checkout.url);
}

export async function createPortalSession(userId: string, returnUrl: string): Promise<string> {
  const session = await call<{ customer_portal_url: string }>('POST', '/v1/customer-sessions/', {
    external_customer_id: userId,
    return_url: returnUrl,
  });
  return withPolarLightTheme(session.customer_portal_url);
}

/** Ends billing immediately. Used before an account is deleted. */
export async function revokeSubscription(subscriptionId: string): Promise<void> {
  await call('DELETE', `/v1/subscriptions/${encodeURIComponent(subscriptionId)}`);
}

/**
 * Standard Webhooks verification. Secrets made before September 2026 are keyed on
 * the raw string, newer ones on the decoded value, so both are tried.
 * https://polar.sh/docs/integrate/webhooks/delivery
 */
export function verifyPolarSignature(rawBody: Buffer, headers: Record<string, string>): boolean {
  const secret = env.POLAR_WEBHOOK_SECRET;
  if (!secret) return false;
  for (const key of [secret, Buffer.from(secret, 'utf8').toString('base64')]) {
    try {
      new Webhook(key).verify(rawBody, headers);
      return true;
    } catch {
      // Try the other key format.
    }
  }
  return false;
}
