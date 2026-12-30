import { useState, type ReactNode } from 'react';
import { Check } from 'lucide-react';
import {
  PLAN_DEFINITIONS,
  formatPrice,
  yearlyPriceCents,
  type BillingInterval,
  type PlanDefinition,
} from '@kinsopa/shared';
import { PlatformRow } from '../brand/PlatformRow';

/** The two paid plans. The page decides what each "Choose" button does. */
export function PricingCards({
  initialInterval = 'month',
  renderAction,
}: {
  initialInterval?: BillingInterval;
  renderAction: (plan: PlanDefinition, interval: BillingInterval) => ReactNode;
}) {
  const [interval, setBillingInterval] = useState<BillingInterval>(initialInterval);

  return (
    <div>
      <div className="flex justify-center">
        <div className="inline-flex rounded-control border border-line bg-surface p-1" role="group" aria-label="Billing period">
          {(['month', 'year'] as const).map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={interval === value}
              onClick={() => setBillingInterval(value)}
              className={`rounded-control px-4 py-1.5 text-[13px] font-semibold transition-colors ${
                interval === value
                  ? 'brand-gradient text-ink shadow-[0_8px_18px_-12px_rgba(242,92,154,0.65)]'
                  : 'text-muted hover:text-ink'
              }`}
            >
              {value === 'month' ? 'Monthly' : 'Yearly · 2 months free'}
            </button>
          ))}
        </div>
      </div>

      <div className="mx-auto mt-8 grid max-w-3xl gap-5 md:grid-cols-2">
        {PLAN_DEFINITIONS.map((plan) => (
          <article
            key={plan.key}
            className={`flex flex-col rounded-card bg-surface p-6 text-left sm:p-7 ${plan.popular ? 'border-2 border-deep-pink' : 'border border-line'}`}
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xl text-ink">{plan.name}</h3>
              {plan.popular ? (
                <span className="brand-gradient rounded-control px-3 py-1 text-[11px] font-semibold text-ink">Most popular</span>
              ) : null}
            </div>
            <p className="mt-1 text-sm text-muted">{plan.audience}</p>
            <p className="mt-5 font-heading text-4xl font-extrabold tracking-tight text-ink">
              {formatPrice(interval === 'year' ? yearlyPriceCents(plan.priceMonthlyCents) : plan.priceMonthlyCents)}
              <span className="ml-1 text-sm font-medium tracking-normal text-muted">/{interval}</span>
            </p>
            <div className="mt-5">{renderAction(plan, interval)}</div>
            <ul className="mt-6 flex-1 space-y-2.5 text-sm text-ink">
              {plan.features.map((feature) => (
                <li key={feature} className="flex items-start gap-2">
                  <Check className="mt-0.5 size-4 shrink-0 text-deep-green" aria-hidden="true" />
                  {feature}
                </li>
              ))}
            </ul>
            <PlatformRow size="small" className="mt-6 border-t border-line pt-5" />
          </article>
        ))}
      </div>

      <p className="mt-5 text-center text-xs text-muted">
        X posting, when enabled, has a monthly allowance because X charges per post.
      </p>
    </div>
  );
}
