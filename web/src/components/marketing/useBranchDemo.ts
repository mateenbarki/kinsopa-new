import { useCallback, useEffect, useRef, useState } from 'react';

export type DemoStage = 'idle' | 'sending' | 'published';

/** Plays once when the visual scrolls into view; `replay` runs it again. */
export function useBranchDemo() {
  const ref = useRef<HTMLDivElement>(null);
  const [stage, setStage] = useState<DemoStage>('idle');
  const [run, setRun] = useState(0);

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
  }, [run]);

  const replay = useCallback(() => {
    setStage('idle');
    setRun((value) => value + 1);
  }, []);

  return { ref, stage, run, replay };
}
