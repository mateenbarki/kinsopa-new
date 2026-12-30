export const PLAN_KEYS = ['free', 'creator', 'studio', 'agency'] as const;

export type PlanKey = (typeof PLAN_KEYS)[number];

export interface PlanDefinition {
  key: PlanKey;
  name: string;
  /** Monthly price in cents. Yearly is always 10 months. */
  priceMonthlyCents: number;
  workspaceLimit: number;
  /** Users per workspace. */
  userLimit: number;
  accountLimit: number;
  /** Null means unlimited under fair use. */
  publishesPerMonth: number | null;
  features: string[];
  sort: number;
}

/**
 * Plans are database records at runtime; this is the seed and the single source
 * of the numbers. Limits are always enforced by the API, never by the UI.
 */
export const PLAN_DEFINITIONS: PlanDefinition[] = [
  {
    key: 'free',
    name: 'Free',
    priceMonthlyCents: 0,
    workspaceLimit: 1,
    userLimit: 1,
    accountLimit: 3,
    publishesPerMonth: 10,
    features: ['1 workspace', '1 user', '3 connected accounts', '10 publishes per month'],
    sort: 1,
  },
  {
    key: 'creator',
    name: 'Creator',
    priceMonthlyCents: 1200,
    workspaceLimit: 1,
    userLimit: 1,
    accountLimit: 10,
    publishesPerMonth: null,
    features: [
      '1 workspace',
      '1 user',
      '10 connected accounts',
      'Unlimited publishes under fair use',
    ],
    sort: 2,
  },
  {
    key: 'studio',
    name: 'Studio',
    priceMonthlyCents: 2900,
    workspaceLimit: 3,
    userLimit: 3,
    accountLimit: 25,
    publishesPerMonth: null,
    features: [
      '3 workspaces',
      '3 users per workspace',
      '25 connected accounts',
      'Unlimited publishes under fair use',
    ],
    sort: 3,
  },
  {
    key: 'agency',
    name: 'Agency',
    priceMonthlyCents: 7900,
    workspaceLimit: 10,
    userLimit: 10,
    accountLimit: 75,
    publishesPerMonth: null,
    features: [
      '10 workspaces',
      '10 users per workspace',
      '75 connected accounts',
      'Unlimited publishes under fair use',
    ],
    sort: 4,
  },
];

export function yearlyPriceCents(monthlyCents: number): number {
  return monthlyCents * 10;
}

export function formatPrice(cents: number): string {
  return cents === 0 ? '$0' : `$${(cents / 100).toFixed(cents % 100 === 0 ? 0 : 2)}`;
}

/** One publish = one post, however many accounts receive it. */
export const PUBLISH_UNIT = 'post';
