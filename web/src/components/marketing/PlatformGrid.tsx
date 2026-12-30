import { PLATFORM_CAPABILITIES, PLATFORM_DISPLAY_ORDER } from '@kinsopa/shared';
import { PlatformIcon } from '../brand/PlatformIcon';

/** Every platform Kinsopa posts to, as equal cards that lift on hover. */
export function PlatformGrid() {
  return (
    <section id="platforms" className="scroll-mt-24 border-t border-line px-5 py-8 md:py-14">
      <div className="mx-auto max-w-[1200px]">
        <h2 className="mx-auto max-w-[22ch] text-center text-[32px] font-bold leading-[1.1] tracking-[-0.02em] text-ink md:text-[48px]">
          Every platform you post to
        </h2>
        <p className="mx-auto mt-4 max-w-[60ch] text-center text-[18px] leading-[1.6] text-muted">
          One post, adjusted for each network you connect.
        </p>

        <ul className="mt-12 grid grid-cols-2 gap-3 sm:gap-4 md:grid-cols-4 lg:grid-cols-5">
          {PLATFORM_DISPLAY_ORDER.map((key) => (
            <li
              key={key}
              className="flex flex-col items-center gap-3 rounded-[24px] border border-line bg-white px-4 py-7 transition duration-200 hover:-translate-y-2 hover:shadow-[0_20px_40px_rgba(31,36,51,0.05)]"
            >
              <PlatformIcon platform={key} size={40} />
              <span className="text-[15px] font-semibold text-ink">
                {PLATFORM_CAPABILITIES[key].label}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
