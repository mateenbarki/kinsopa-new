import { useId } from 'react';
import type { PlatformKey } from '@kinsopa/shared';
import { PLATFORM_PATHS } from './platformPaths';

const COLOURS: Record<PlatformKey, string> = {
  x: '#000000',
  instagram: '#E4405F',
  linkedin: '#0A66C2',
  facebook: '#0866FF',
  tiktok: '#000000',
  youtube: '#FF0000',
  threads: '#000000',
  pinterest: '#E60023',
};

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
  muted = false,
  className = '',
}: {
  platform: PlatformKey;
  /** Pixels; omit sizing by passing a class such as `size-6` with size 0. */
  size?: number;
  muted?: boolean;
  className?: string;
}) {
  const gradientId = useId();
  const gradient = platform === 'instagram' && !muted;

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
            <stop offset="0" stopColor="#FEDA75" />
            <stop offset="0.25" stopColor="#FA7E1E" />
            <stop offset="0.5" stopColor="#D62976" />
            <stop offset="0.75" stopColor="#962FBF" />
            <stop offset="1" stopColor="#4F5BD5" />
          </linearGradient>
        </defs>
      ) : null}
      <path
        d={PLATFORM_PATHS[platform]}
        fill={muted ? '#A9AFAC' : gradient ? `url(#${gradientId})` : COLOURS[platform]}
      />
    </svg>
  );
}
