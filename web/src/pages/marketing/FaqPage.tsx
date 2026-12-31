import { Faq } from '../../components/marketing/Faq';

/** The standalone FAQ page: the homepage answers, reachable at a real URL. */
export function FaqPage() {
  return (
    <section className="px-5 py-14">
      <div className="mx-auto max-w-[820px]">
        <h1 className="text-center text-[32px] font-bold leading-[1.1] tracking-[-0.02em] text-ink md:text-[48px]">
          Questions
        </h1>
        <p className="mx-auto mb-10 mt-4 max-w-[60ch] text-center text-[18px] leading-[1.6] text-muted">
          Everything about posting, your accounts and your data.
        </p>
        <Faq />
      </div>
    </section>
  );
}
