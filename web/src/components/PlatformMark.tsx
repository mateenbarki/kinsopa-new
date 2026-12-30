import { PLATFORM_CAPABILITIES, type PlatformKey } from '@kinsopa/shared';

/**
 * Platform tiles use a neutral monogram rather than a redrawn logo. Official
 * brand marks must be dropped in as SVG assets under each platform's brand
 * guidelines before launch; nothing here imitates a logo.
 */
export function PlatformMark({
  platform,
  size = 32,
  className = '',
}: {
  platform: PlatformKey | string;
  size?: number;
  className?: string;
}) {
  const label =
    platform in PLATFORM_CAPABILITIES
      ? PLATFORM_CAPABILITIES[platform as PlatformKey].label
      : platform;

  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center rounded-[7px] border border-line bg-canvas font-heading font-semibold text-ink ${className}`}
      style={{ width: size, height: size, fontSize: Math.round(size * 0.42) }}
      role="img"
      aria-label={label}
      title={label}
    >
      {label.slice(0, 1).toUpperCase()}
    </span>
  );
}
