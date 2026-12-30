import { PLATFORM_CAPABILITIES, PLATFORM_DISPLAY_ORDER } from '@kinsopa/shared';
import { PlatformIcon } from './PlatformIcon';

const SIZES = {
  hero: { row: 'gap-5 sm:gap-6', icon: 'size-6 sm:size-7' },
  small: { row: 'gap-3', icon: 'size-[18px]' },
};

/** Every platform in one evenly spaced row, each in its own colours. */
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
      <ul className={`flex flex-wrap items-center justify-center ${sizes.row}`} aria-label="Platforms">
        {PLATFORM_DISPLAY_ORDER.map((key) => (
          <li key={key} className="flex items-center">
            <span role="img" aria-label={PLATFORM_CAPABILITIES[key].label}>
              <PlatformIcon platform={key} size={0} className={sizes.icon} />
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
