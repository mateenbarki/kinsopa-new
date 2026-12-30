import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { DemoStage } from './useBranchDemo';

/** Curves that leave one point and branch to `count` evenly spaced targets, like the logo's arrows. */
export function BranchLines({ count, stage }: { count: number; stage: DemoStage }) {
  const ref = useRef<HTMLDivElement>(null);
  const [{ width, height }, setSize] = useState({ width: 0, height: 0 });
  const id = useId();

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setSize({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const paths = Array.from({ length: count }, (_, index) => {
    const y = (height * (index + 0.5)) / count;
    const mid = height / 2;
    return { y, d: `M0 ${mid} C ${width * 0.55} ${mid}, ${width * 0.45} ${y}, ${width - 3} ${y}` };
  });

  const line = `url(#line-${id})`;
  const pulse = `url(#pulse-${id})`;

  return (
    <div ref={ref} className="relative self-stretch" aria-hidden="true">
      <svg className="absolute inset-0 overflow-visible" width={width} height={height} fill="none">
        <defs>
          <linearGradient id={`line-${id}`} x1="0" x2={width} gradientUnits="userSpaceOnUse">
            <stop offset="0" stopColor="#2EBD7A" />
            <stop offset="0.55" stopColor="#F5C3A8" />
            <stop offset="1" stopColor="#F25C9A" />
          </linearGradient>
          <linearGradient id={`pulse-${id}`} x1="0" x2={width} gradientUnits="userSpaceOnUse">
            <stop offset="0" stopColor="#F25C9A" />
            <stop offset="1" stopColor="#2EBD7A" />
          </linearGradient>
        </defs>
        {paths.map(({ y, d }, index) => (
          <g key={index}>
            <path d={d} stroke={line} strokeWidth="2" strokeLinecap="round" />
            <path
              d={`M${width - 10} ${y - 6} L${width - 3} ${y} L${width - 10} ${y + 6}`}
              stroke={line}
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            {stage === 'sending' ? (
              <path d={d} pathLength={100} className="branch-pulse" stroke={pulse} strokeWidth="5" strokeLinecap="round" />
            ) : null}
          </g>
        ))}
      </svg>
    </div>
  );
}
