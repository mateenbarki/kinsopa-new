import { MarketingPricing } from '../../components/marketing/MarketingPricing';

export function PricingPage() {
  return (
    <section className="px-5 py-14 text-center">
      <h1 className="text-4xl font-extrabold text-ink md:text-5xl">Pricing</h1>
      <p className="mb-8 mt-3 text-muted">Pick a plan. Cancel anytime.</p>
      <MarketingPricing />
    </section>
  );
}
