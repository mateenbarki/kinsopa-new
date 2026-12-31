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

/** A yearly plan is charged once a year, so the card shows what that works out to per month. */
function monthlyEquivalentCents(monthlyCents: number, interval: BillingInterval): number {
  return interval === 'year' ? Math.floor(yearlyPriceCents(monthlyCents) / 12) : monthlyCents;
}

/** The two paid plans. The page decides what each plan's button does. */
export function PricingCards({
  initialInterval = 'month',
  renderAction,
  tone = 'app',
}: {
  initialInterval?: BillingInterval;
  renderAction: (plan: PlanDefinition, interval: BillingInterval) => ReactNode;
  /** `marketing` only changes scale and shadow; the numbers stay the same. */
  tone?: 'app' | 'marketing';
}) {
  const [interval, setBillingInterval] = useState<BillingInterval>(initialInterval);
  const marketing = tone === 'marketing';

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
                  ? 'bg-rose text-white'
                  : 'text-muted hover:text-ink'
              }`}
            >
              {value === 'month' ? 'Monthly' : 'Yearly · 2 months free'}
            </button>
          ))}
        </div>
      </div>

      <div className="mx-auto mt-8 grid max-w-3xl items-stretch gap-5 md:grid-cols-2">
        {PLAN_DEFINITIONS.map((plan) => (
          <article
            key={plan.key}
            className={`flex h-full flex-col rounded-card bg-surface p-6 text-left sm:p-8 ${
              plan.popular ? 'border-2 border-deep-pink' : 'border border-line'
            } ${marketing ? 'shadow-[0_20px_40px_rgba(31,36,51,0.04)]' : ''}`}
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xl text-ink">{plan.name}</h3>
              {plan.popular ? (
                <span className="rounded-control bg-rose px-3 py-1 text-[11px] font-semibold text-white">Most popular</span>
              ) : null}
            </div>
            <p className="mt-1 text-sm text-muted">{plan.audience}</p>
            <p
              className={`mt-5 font-heading font-extrabold tracking-tight text-ink ${
                marketing ? 'text-[40px] md:text-[48px]' : 'text-4xl'
              }`}
            >
              {formatPrice(monthlyEquivalentCents(plan.priceMonthlyCents, interval))}
              <span className="ml-1 text-sm font-medium tracking-normal text-muted">/month</span>
            </p>
            {interval === 'year' ? (
              <p className="mt-1 text-sm text-muted">
                Billed {formatPrice(yearlyPriceCents(plan.priceMonthlyCents))} a year
              </p>
            ) : null}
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
    </div>
  );
}
