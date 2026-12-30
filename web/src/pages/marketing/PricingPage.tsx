import { useState } from 'react';
import { Check } from 'lucide-react';
import { formatPrice, yearlyPriceCents } from '@kinsopa/shared';
import { ButtonLink } from '../../components/ui/Button';
import { ErrorState, LoadingBlock } from '../../components/ui/Feedback';
import { usePlans } from '../../lib/queries';
import { ApiClientError } from '../../lib/api';

export function PricingPage() {
  const [yearly, setYearly] = useState(false);
  const { data, isLoading, error, refetch } = usePlans();

  return (
    <section className="mx-auto w-full max-w-6xl px-5 py-14">
      <header className="max-w-2xl">
        <h1 className="font-heading text-3xl font-semibold tracking-tight text-ink">Pricing</h1>
        <p className="mt-3 text-[15px] leading-7 text-muted">
          Pay for the number of workspaces, people and connected accounts you need. One publish is one
          post, however many accounts receive it. Yearly billing costs 10 months.
        </p>
      </header>

      <div className="mt-7 inline-flex items-center rounded-control border border-line bg-surface p-1">
        <button
          type="button"
          onClick={() => setYearly(false)}
          aria-pressed={!yearly}
          className={`rounded-[6px] px-3 py-1.5 text-[13px] font-medium ${!yearly ? 'bg-ink text-white' : 'text-muted hover:text-ink'}`}
        >
          Monthly
        </button>
        <button
          type="button"
          onClick={() => setYearly(true)}
          aria-pressed={yearly}
          className={`rounded-[6px] px-3 py-1.5 text-[13px] font-medium ${yearly ? 'bg-ink text-white' : 'text-muted hover:text-ink'}`}
        >
          Yearly <span className="ml-1 text-[11px] opacity-80">2 months free</span>
        </button>
      </div>

      <div className="mt-8">
        {isLoading ? <LoadingBlock label="Loading plans" /> : null}
        {error ? (
          <ErrorState
            message={
              error instanceof ApiClientError
                ? error.message
                : 'Plans could not be loaded from the API.'
            }
            onRetry={() => void refetch()}
          />
        ) : null}
        {data ? (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {data.plans.map((plan) => {
              const price = yearly ? plan.priceYearlyCents : plan.priceMonthlyCents;
              return (
                <div
                  key={plan.key}
                  className={`flex flex-col rounded-card border bg-surface p-5 ${
                    plan.key === 'studio' ? 'border-deep-green' : 'border-line'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <h2 className="font-heading text-[15px] font-semibold text-ink">{plan.name}</h2>
                    {plan.key === 'studio' ? (
                      <span className="rounded-full border border-[#c4e6d6] bg-[#f1faf6] px-2 py-0.5 text-[11px] font-medium text-deep-green">
                        Popular
                      </span>
                    ) : null}
                  </div>
                  <p className="mt-3 font-heading text-[26px] font-semibold text-ink">
                    {formatPrice(price)}
                    <span className="ml-1 text-[12px] font-normal text-muted">
                      {price === 0 ? '' : yearly ? '/ year' : '/ month'}
                    </span>
                  </p>
                  <ul className="mt-4 flex-1 space-y-2 text-[13px] text-muted">
                    {plan.features.map((feature) => (
                      <li key={feature} className="flex items-start gap-1.5">
                        <Check className="mt-0.5 size-3.5 shrink-0 text-brand-green" aria-hidden="true" />
                        <span>{feature}</span>
                      </li>
                    ))}
                  </ul>
                  <div className="mt-5">
                    <ButtonLink
                      to="/sign-up"
                      variant={plan.key === 'studio' ? 'primary' : 'secondary'}
                      className="w-full"
                    >
                      {plan.priceMonthlyCents === 0 ? 'Start free' : `Choose ${plan.name}`}
                    </ButtonLink>
                  </div>
                  {plan.priceMonthlyCents > 0 ? (
                    <p className="mt-2 text-center text-[11px] text-muted">
                      Yearly: {formatPrice(yearlyPriceCents(plan.priceMonthlyCents))}
                    </p>
                  ) : null}
                </div>
              );
            })}
          </div>
        ) : null}
      </div>

      <div className="mt-10 rounded-card border border-line bg-surface p-5">
        <h2 className="font-heading text-[14px] font-semibold text-ink">What every plan includes</h2>
        <ul className="mt-3 grid gap-2 text-[13px] text-muted sm:grid-cols-2">
          <li>Per-platform versions with live limit checks</li>
          <li>Encrypted tokens and official OAuth</li>
          <li>Workspace roles: Owner, Admin, Editor, Viewer</li>
          <li>Media passes through and is deleted — never stored</li>
        </ul>
        <p className="mt-4 text-[12px] leading-5 text-muted">
          Scheduling, analytics and AI captions are not included on any plan — they are not built yet.
          Paid plans are billed through Polar; until billing is connected, choosing a plan creates your
          account on the Free plan.
        </p>
      </div>
    </section>
  );
}
