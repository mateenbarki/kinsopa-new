import { PLATFORM_CAPABILITIES, PLATFORM_DISPLAY_ORDER } from '@kinsopa/shared';
import { PlatformIcon } from './PlatformIcon';

const SIZES = {
  hero: { row: 'gap-4 sm:gap-6', icon: 'size-6 sm:size-7' },
  small: { row: 'gap-3', icon: 'size-[18px]' },
};

/**
 * Every platform, in one row, always in its own colours. Ones that are not live
 * yet carry a tiny "Soon" label instead of a hover prompt.
 */
export function PlatformRow({
  size = 'hero',
  className = '',
}: {
  size?: keyof typeof SIZES;
  className?: string;
}) {
  const sizes = SIZES[size];

  return (
    <div className={className}>
      <ul className={`flex flex-wrap items-start justify-center ${sizes.row}`} aria-label="Platforms">
        {PLATFORM_DISPLAY_ORDER.map((key) => {
          const { label, live } = PLATFORM_CAPABILITIES[key];
          return (
            <li key={key} className="flex flex-col items-center gap-1">
              <span role="img" aria-label={live ? label : `${label}: coming soon`}>
                <PlatformIcon platform={key} size={0} className={sizes.icon} />
              </span>
              {live ? null : (
                <span className="text-[10px] font-medium leading-none text-muted" aria-hidden="true">
                  Soon
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
