import { CalendarClock } from 'lucide-react';
import { MarketingButtonLink } from './MarketingButton';
import { SectionLabel } from './SectionLabel';
import { WeekCalendar } from './WeekCalendar';
import { useStartPath } from '../../lib/planLinks';

/** The week visual left, the text right. */
export function Scheduling() {
  const startPath = useStartPath();

  return (
    <section id="scheduling" className="scroll-mt-24 border-t border-line px-5 py-8 md:py-14">
      <div className="mx-auto grid max-w-[1200px] items-center gap-12 md:grid-cols-2 md:gap-16">
        <div className="order-2 md:order-1">
          <WeekCalendar />
        </div>

        <div className="order-1 md:order-2">
          <SectionLabel icon={CalendarClock}>Scheduling</SectionLabel>
          <h2 className="mt-5 text-[32px] font-bold leading-[1.1] tracking-[-0.02em] text-ink md:text-[48px]">
            Schedule posts <span className="text-rose">ahead</span>
          </h2>
          <p className="mt-5 max-w-[46ch] text-[18px] leading-[1.6] text-muted">
            Give each post a day and a time, and let the week fill itself. You always see what is
            going out where before anything is published.
          </p>
          <div className="mt-8 flex flex-wrap items-center gap-3">
            <MarketingButtonLink to={startPath} arrow>
              Start scheduling
            </MarketingButtonLink>
          </div>
          <p className="mt-4 text-[15px] text-muted">
            Pick a day and a time in the composer, in your own time zone, and Kinsopa publishes
            the post for you.
          </p>
        </div>
      </div>
    </section>
  );
}
