/** Paid plans only: there is no free plan, and every plan starts with a 7 day trial. */
export const PLAN_KEYS = ['creator', 'agency'] as const;

export type PlanKey = (typeof PLAN_KEYS)[number];

export type BillingInterval = 'month' | 'year';

export interface PlanDefinition {
  key: PlanKey;
  name: string;
  audience: string;
  /** Monthly price in cents. Yearly is always 10 months. */
  priceMonthlyCents: number;
  workspaceLimit: number;
  /** Team members across the subscriber's workspaces, including them. */
  userLimit: number;
  /** Connected accounts across the subscriber's workspaces. */
  accountLimit: number;
  features: string[];
  popular: boolean;
  sort: number;
}

/**
 * Plans are database records at runtime; this is the seed and the single source
 * of the numbers. Limits are always enforced by the API, never by the UI.
 */
export const PLAN_DEFINITIONS: PlanDefinition[] = [
  {
    key: 'creator',
    name: 'Creator',
    audience: 'For one person growing a brand',
    priceMonthlyCents: 3500,
    workspaceLimit: 1,
    userLimit: 1,
    accountLimit: 15,
    features: [
      '15 connected accounts',
      'Several accounts per platform',
      'Unlimited posts (fair use)',
      'A custom version for every account',
      'Images, video and carousels',
      'Live previews',
      'Publishing status and retry',
    ],
    popular: true,
    sort: 1,
  },
  {
    key: 'agency',
    name: 'Agency',
    audience: 'For teams and client work',
    priceMonthlyCents: 9900,
    workspaceLimit: 10,
    userLimit: 10,
    accountLimit: 99,
    features: ['Everything in Creator', '99 connected accounts', '10 team members', '10 workspaces', 'Roles'],
    popular: false,
    sort: 2,
  },
];

export function yearlyPriceCents(monthlyCents: number): number {
  return monthlyCents * 10;
}

export function formatPrice(cents: number): string {
  return `$${(cents / 100).toFixed(cents % 100 === 0 ? 0 : 2)}`;
}

export function isPlanKey(value: unknown): value is PlanKey {
  return PLAN_KEYS.includes(value as PlanKey);
}
