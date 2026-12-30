import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { DemoStage } from './useBranchDemo';

/** Thin grey lines leaving the composer and reaching each platform row. */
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

  const mid = height / 2;
  const paths = Array.from({ length: count }, (_, index) => {
    const y = (height * (index + 0.5)) / count;
    return { y, d: `M0 ${mid} C ${width * 0.55} ${mid}, ${width * 0.45} ${y}, ${width} ${y}` };
  });

  return (
    <div ref={ref} className="relative self-stretch" aria-hidden="true">
      <svg className="absolute inset-0 overflow-visible" width={width} height={height} fill="none">
        {paths.map(({ y, d }, index) => (
          <g key={index}>
            <path d={d} stroke="#E6E6E9" strokeWidth="1.5" strokeLinecap="round" />
            {stage === 'sending' ? (
              <path
                id={`${id}-${index}`}
                d={d}
                pathLength={100}
                className="rose-pulse"
                stroke="#B0235F"
                strokeWidth="3"
                strokeLinecap="round"
              />
            ) : null}
            <circle cx={width} cy={y} r="2.5" fill="#E6E6E9" />
          </g>
        ))}
      </svg>
    </div>
  );
}
