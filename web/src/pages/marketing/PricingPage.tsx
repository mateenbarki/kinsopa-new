import { BackHomeLink } from '../../components/layout/BackHomeLink';
import { MarketingPricing } from '../../components/marketing/MarketingPricing';

export function PricingPage() {
  return (
    <section className="px-5 py-10 text-center">
      <div className="mx-auto w-full max-w-[1080px] text-left">
        <BackHomeLink />
      </div>
      <h1 className="mt-6 text-4xl font-extrabold text-ink md:text-5xl">Pricing</h1>
      <p className="mb-8 mt-3 text-muted">Pick a plan. Cancel anytime.</p>
      <MarketingPricing />
    </section>
  );
}
