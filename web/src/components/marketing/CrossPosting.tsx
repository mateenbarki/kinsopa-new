import { Send } from 'lucide-react';
import { MarketingButtonLink } from './MarketingButton';
import { SectionLabel } from './SectionLabel';
import { FlowDiagram } from './FlowDiagram';
import { useStartPath } from '../../lib/planLinks';

/** Text left, the bridge diagram right. */
export function CrossPosting() {
  const startPath = useStartPath();

  return (
    <section id="cross-posting" className="scroll-mt-24 border-t border-line px-5 py-8 md:py-14">
      <div className="mx-auto grid max-w-[1200px] items-center gap-12 md:grid-cols-2 md:gap-16">
        <div>
          <SectionLabel icon={Send}>Cross-posting</SectionLabel>
          <h2 className="mt-5 text-[32px] font-bold leading-[1.1] tracking-[-0.02em] text-ink md:text-[48px]">
            Post to every platform in <span className="text-rose">one click</span>
          </h2>
          <p className="mt-5 max-w-[46ch] text-[18px] leading-[1.6] text-muted">
            Write your post once, then publish it to every connected account together. No switching
            between apps, no copying and pasting, and nothing forgotten on the network you opened
            last.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <MarketingButtonLink to={startPath} arrow>
              Start posting
            </MarketingButtonLink>
            <MarketingButtonLink to="/" state={{ scrollTo: 'platforms' }} variant="secondary">
              View platforms
            </MarketingButtonLink>
          </div>
        </div>

        <FlowDiagram />
      </div>
    </section>
  );
}
