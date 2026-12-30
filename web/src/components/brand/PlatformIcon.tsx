import { useId } from 'react';
import type { PlatformKey } from '@kinsopa/shared';
import { PLATFORM_PATHS } from './platformPaths';

export const PLATFORM_COLORS: Record<PlatformKey, string> = {
  x: '#000000',
  instagram: '#E4405F',
  linkedin: '#0A66C2',
  facebook: '#0866FF',
  tiktok: '#000000',
  youtube: '#FF0000',
  threads: '#000000',
  pinterest: '#E60023',
};

/** Instagram's official gradient, shared by every place the mark is drawn. */
export const INSTAGRAM_STOPS = [
  { offset: '0', color: '#FEDA75' },
  { offset: '0.25', color: '#FA7E1E' },
  { offset: '0.5', color: '#D62976' },
  { offset: '0.75', color: '#962FBF' },
  { offset: '1', color: '#4F5BD5' },
] as const;

/** Marks with different ink coverage are scaled so none looks larger. */
const OPTICAL_SCALE: Record<PlatformKey, number> = {
  x: 0.88,
  instagram: 0.96,
  linkedin: 0.92,
  facebook: 1,
  tiktok: 0.98,
  youtube: 1.08,
  threads: 0.96,
  pinterest: 1,
};

export function PlatformIcon({
  platform,
  size = 20,
  className = '',
}: {
  platform: PlatformKey;
  /** Pixels; omit sizing by passing a class such as `size-6` with size 0. */
  size?: number;
  className?: string;
}) {
  const gradientId = useId();
  const gradient = platform === 'instagram';

  return (
    <svg
      viewBox="0 0 24 24"
      className={`shrink-0 ${className}`}
      style={{ ...(size ? { width: size, height: size } : {}), scale: String(OPTICAL_SCALE[platform]) }}
      aria-hidden="true"
    >
      {gradient ? (
        <defs>
          <linearGradient id={gradientId} x1="0" y1="1" x2="1" y2="0">
            {INSTAGRAM_STOPS.map((stop) => (
              <stop key={stop.offset} offset={stop.offset} stopColor={stop.color} />
            ))}
          </linearGradient>
        </defs>
      ) : null}
      <path d={PLATFORM_PATHS[platform]} fill={gradient ? `url(#${gradientId})` : PLATFORM_COLORS[platform]} />
    </svg>
  );
}
