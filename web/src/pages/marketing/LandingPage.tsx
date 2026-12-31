import { PLAN_DEFINITIONS, formatPrice } from '@kinsopa/shared';
import { PlatformRow } from '../../components/brand/PlatformRow';
import { Faq } from '../../components/marketing/Faq';
import { MarketingPricing } from '../../components/marketing/MarketingPricing';
import { MarketingButtonLink } from '../../components/marketing/MarketingButton';
import { CrossPosting } from '../../components/marketing/CrossPosting';
import { Scheduling } from '../../components/marketing/Scheduling';
import { PlatformGrid } from '../../components/marketing/PlatformGrid';
import { useStartPath } from '../../lib/planLinks';

const FROM_PRICE = formatPrice(Math.min(...PLAN_DEFINITIONS.map((plan) => plan.priceMonthlyCents)));

/** 112px between sections on desktop, 64px on mobile: 56/56 and 32/32 per side. */
const SECTION = 'border-t border-line px-5 py-8 md:py-14';
const H2 = 'text-center text-[32px] font-bold leading-[1.1] tracking-[-0.02em] text-ink md:text-[48px]';
const LEAD = 'mx-auto mt-4 max-w-[60ch] text-center text-[18px] leading-[1.6] text-muted';

export function LandingPage() {
  const startPath = useStartPath();

  return (
    <>
      <section className="px-5 pb-8 pt-14 text-center md:pb-14 md:pt-20">
        <div className="mx-auto max-w-[1200px]">
          <PlatformRow size="large" />
          <h1 className="mx-auto mt-8 max-w-[15ch] text-[40px] font-bold leading-[1.05] tracking-[-0.03em] text-ink md:mt-10 md:text-[68px]">
            <span className="block">Post once.</span>
            <span className="block">Show up everywhere.</span>
          </h1>
          <p className="mx-auto mt-6 max-w-[52ch] text-[18px] leading-[1.6] text-muted">
            Write your post, fine-tune it for each platform and publish to all your accounts
            together.
          </p>
          <div className="mt-9">
            <MarketingButtonLink to={startPath} arrow>
              Try it for free
            </MarketingButtonLink>
          </div>
          <p className="mt-4 text-[15px] text-muted">From {FROM_PRICE} a month. Cancel anytime.</p>
        </div>
      </section>

      <CrossPosting />
      <Scheduling />
      <PlatformGrid />

      <section id="pricing" className={`scroll-mt-24 ${SECTION}`}>
        <div className="mx-auto max-w-[1200px]">
          <h2 className={H2}>Simple pricing</h2>
          <p className={LEAD}>Both plans include every platform and unlimited posts.</p>
          <div className="mt-10">
            <MarketingPricing />
          </div>
        </div>
      </section>

      <section id="faq" className={`scroll-mt-24 ${SECTION}`}>
        <div className="mx-auto max-w-[820px]">
          <h2 className={`mb-10 ${H2}`}>Questions</h2>
          <Faq />
        </div>
      </section>

      <section className="px-5 pb-8 pt-8 md:pb-14 md:pt-14">
        <div className="mx-auto max-w-[1200px] rounded-[24px] bg-accent-soft px-6 py-14 text-center md:py-20">
          <h2 className="mx-auto max-w-[20ch] text-[32px] font-bold leading-[1.1] tracking-[-0.02em] text-ink md:text-[48px]">
            Ready to post everywhere?
          </h2>
          <p className="mx-auto mt-4 max-w-[52ch] text-[18px] leading-[1.6] text-muted">
            Write it once, adjust it per platform and publish to every account together.
          </p>
          <div className="mt-8 flex justify-center">
            <MarketingButtonLink to={startPath} arrow>
              Try for free
            </MarketingButtonLink>
          </div>
        </div>
      </section>
    </>
  );
}
