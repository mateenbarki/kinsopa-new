import { PLATFORM_CAPABILITIES, type PlatformKey } from '@kinsopa/shared';
import { PlatformIcon } from './brand/PlatformIcon';

/** A platform's mark with its name as alt text. */
export function PlatformMark({
  platform,
  size = 24,
  className = '',
}: {
  platform: PlatformKey | string;
  size?: number;
  className?: string;
}) {
  if (!(platform in PLATFORM_CAPABILITIES)) return null;
  const key = platform as PlatformKey;
  const { label } = PLATFORM_CAPABILITIES[key];

  return (
    <span className={`inline-flex shrink-0 ${className}`} role="img" aria-label={label} title={label}>
      <PlatformIcon platform={key} size={size} />
    </span>
  );
}
