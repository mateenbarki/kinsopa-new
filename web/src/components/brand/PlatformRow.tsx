import { PLATFORM_CAPABILITIES, PLATFORM_DISPLAY_ORDER } from '@kinsopa/shared';
import { PlatformIcon } from './PlatformIcon';

const SIZES = {
  hero: { row: 'gap-[14px] sm:gap-5', icon: 'size-6 sm:size-8' },
  small: { row: 'gap-3', icon: 'size-[18px]' },
};

/**
 * Every platform, in one row. Live ones are in colour; the rest are greyed until
 * their `live` flag in the platform config is turned on.
 */
export function PlatformRow({
  size = 'hero',
  note = false,
  className = '',
}: {
  size?: keyof typeof SIZES;
  note?: boolean;
  className?: string;
}) {
  const someComing = PLATFORM_DISPLAY_ORDER.some((key) => !PLATFORM_CAPABILITIES[key].live);
  const sizes = SIZES[size];

  return (
    <div className={className}>
      <ul className={`flex flex-nowrap items-center justify-center ${sizes.row}`} aria-label="Platforms">
        {PLATFORM_DISPLAY_ORDER.map((key) => {
          const { label, live } = PLATFORM_CAPABILITIES[key];
          const name = live ? label : `${label}: coming soon`;
          return (
            <li key={key} className="group relative flex">
              <span
                role="img"
                aria-label={name}
                tabIndex={0}
                className="rounded transition-transform duration-200 group-hover:-translate-y-1"
              >
                <PlatformIcon platform={key} size={0} muted={!live} className={sizes.icon} />
              </span>
              <span
                aria-hidden="true"
                className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-2 hidden -translate-x-1/2 whitespace-nowrap rounded-md bg-ink px-2 py-1 text-[11px] font-medium text-white group-focus-within:block group-hover:block"
              >
                {live ? label : `${label} · Coming soon`}
              </span>
            </li>
          );
        })}
      </ul>
      {note && someComing ? (
        <p className="mt-2 text-center text-xs text-muted">More platforms coming soon</p>
      ) : null}
    </div>
  );
}
