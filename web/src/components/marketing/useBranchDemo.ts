import { useEffect, useRef, useState } from 'react';

export type DemoStage = 'idle' | 'sending' | 'published';

/** Plays once when the visual scrolls into view, then rests on "Published". */
export function useBranchDemo() {
  const ref = useRef<HTMLDivElement>(null);
  const [stage, setStage] = useState<DemoStage>('idle');

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    let timer = 0;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return;
        observer.disconnect();
        setStage(reduced ? 'published' : 'sending');
        timer = window.setTimeout(() => setStage('published'), reduced ? 0 : 1100);
      },
      { threshold: 0.2 },
    );
    observer.observe(element);
    return () => {
      observer.disconnect();
      window.clearTimeout(timer);
    };
  }, []);

  return { ref, stage };
}
