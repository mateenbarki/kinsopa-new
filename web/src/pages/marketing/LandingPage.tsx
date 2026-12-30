import type { ReactNode } from 'react';
import { ArrowRight, ShieldCheck } from 'lucide-react';
import { PLAN_DEFINITIONS, formatPrice } from '@kinsopa/shared';
import { PlatformRow } from '../../components/brand/PlatformRow';
import { Logo } from '../../components/Logo';
import { ButtonLink } from '../../components/ui/Button';
import { Faq } from '../../components/marketing/Faq';
import { HeroDemo } from '../../components/marketing/HeroDemo';
import { MarketingPricing } from '../../components/marketing/MarketingPricing';
import { PlatformExplorer } from '../../components/marketing/PlatformExplorer';
import { StatusDemo } from '../../components/marketing/StatusDemo';
import { Steps } from '../../components/marketing/Steps';
import { useStartPath } from '../../lib/planLinks';

const FROM_PRICE = formatPrice(Math.min(...PLAN_DEFINITIONS.map((plan) => plan.priceMonthlyCents)));

export function LandingPage() {
  const startPath = useStartPath();

  return (
    <>
      <section className="relative isolate overflow-x-clip px-5 pb-12 pt-4 text-center sm:pt-6">
        <h1 className="mx-auto font-extrabold text-ink text-[40px] leading-[1.03] tracking-[-0.04em] md:text-[60px]">
          <span className="block">Post once.</span> <span className="block">Show up everywhere.</span>
        </h1>
        <p className="mx-auto mt-3.5 max-w-xl text-base leading-7 text-muted md:text-lg">
          Write your post, fine-tune it for each platform and publish to all your accounts together.
        </p>
        <ButtonLink
          to={startPath}
          size="lg"
          className="mt-5"
          iconRight={<ArrowRight className="size-4" aria-hidden="true" />}
        >
          Get started
        </ButtonLink>
        <p className="mt-2.5 text-sm text-muted">From {FROM_PRICE} a month. Cancel anytime.</p>
        <p className="mt-4 text-[11px] font-semibold uppercase tracking-[0.14em] text-muted">Publish to</p>
        <PlatformRow className="mt-2" />
        <div className="mt-6">
          <HeroDemo />
        </div>
      </section>

      <Section id="how-it-works" title="Three steps">
        <Steps />
      </Section>

      <Section id="platforms" title="Made for each platform">
        <PlatformExplorer />
      </Section>

      <Section id="status" title="One failed post never holds back the rest." narrow>
        <StatusDemo />
      </Section>

      <section className="border-y border-line bg-soft px-5 py-10">
        <p className="mx-auto flex max-w-3xl flex-col items-center gap-3 text-center font-heading text-lg font-bold text-ink sm:flex-row sm:justify-center">
          <ShieldCheck className="size-6 shrink-0 text-deep-pink" aria-hidden="true" />
          Your media passes through and is then deleted. We don’t keep a copy.
        </p>
      </section>

      <Section id="pricing" title="Pricing">
        <MarketingPricing />
      </Section>

      <Section id="faq" title="Questions" narrow>
        <Faq />
      </Section>

      <section className="bg-ink px-5 py-20 text-center">
        <Logo tone="light" size={36} />
        <h2 className="mx-auto mt-6 max-w-[16ch] text-3xl text-white md:text-5xl">Your content. Everywhere.</h2>
        <ButtonLink to={startPath} size="lg" variant="inverse" className="mt-8">
          Get started
        </ButtonLink>
      </section>
    </>
  );
}

function Section({ id, title, narrow, children }: { id?: string; title: string; narrow?: boolean; children: ReactNode }) {
  return (
    <section id={id} className="scroll-mt-20 px-5 py-16 md:py-24">
      <div className={`mx-auto ${narrow ? 'max-w-2xl' : 'max-w-5xl'}`}>
        <h2 className="mx-auto mb-10 max-w-[20ch] text-center text-3xl text-ink md:text-[40px] md:leading-[1.15]">{title}</h2>
        {children}
      </div>
    </section>
  );
}
