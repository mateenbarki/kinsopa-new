import { useEffect, type RefObject } from 'react';

/**
 * One clock for the whole diagram. Every dot and tick reads its position from
 * this timeline, so the phases can never drift apart.
 */
const TIMING = {
  inbound: 800,
  /** The K's breath runs *under* the split, so it moves with the dots. */
  pulse: 520,
  outbound: 900,
  settle: 300,
  hold: 1200,
  fade: 300,
  rest: 300,
} as const;

const INBOUND_END = TIMING.inbound;
/** The post splits at the instant it reaches the K — never before. */
const OUTBOUND_START = INBOUND_END;
const PULSE_END = INBOUND_END + TIMING.pulse;
const OUTBOUND_END = OUTBOUND_START + TIMING.outbound;
const SETTLE_END = OUTBOUND_END + TIMING.settle;
const HOLD_END = SETTLE_END + TIMING.hold;
const FADE_END = HOLD_END + TIMING.fade;
export const FLOW_CYCLE = FADE_END + TIMING.rest;

const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

/** A tick that lands with a small overshoot. */
const easeOutBack = (t: number) => {
  const c = 1.70158;
  const p = t - 1;
  return 1 + (c + 1) * p * p * p + c * p * p;
};

const setOpacity = (element: SVGElement, value: number) => {
  element.style.opacity = String(value);
};

export function useFlowTimeline(
  containerRef: RefObject<HTMLDivElement | null>,
  hub: { x: number; y: number },
) {
  useEffect(() => {
    const root = containerRef.current;
    if (!root) return;

    const inboundPath = root.querySelector<SVGPathElement>('[data-flow="inbound-path"]');
    const inboundDot = root.querySelector<SVGCircleElement>('[data-flow="inbound-dot"]');
    const hubGroup = root.querySelector<SVGGElement>('[data-flow="hub"]');
    const lanePaths = [...root.querySelectorAll<SVGPathElement>('[data-flow="lane-path"]')];
    const laneDots = [...root.querySelectorAll<SVGCircleElement>('[data-flow="lane-dot"]')];
    const checks = [...root.querySelectorAll<SVGGElement>('[data-flow="check"]')];
    if (!inboundPath || !inboundDot || !hubGroup || lanePaths.length !== laneDots.length) return;

    const lengths = lanePaths.map((path) => path.getTotalLength());
    const inboundLength = inboundPath.getTotalLength();

    const placeDot = (
      dot: SVGCircleElement,
      path: SVGPathElement,
      length: number,
      progress: number,
    ) => {
      const point = path.getPointAtLength(length * Math.min(1, Math.max(0, progress)));
      dot.setAttribute('transform', `translate(${point.x.toFixed(2)} ${point.y.toFixed(2)})`);
    };

    const paintChecks = (scale: number, opacity: number) => {
      for (const check of checks) {
        check.setAttribute(
          'transform',
          `translate(11 11) scale(${scale.toFixed(3)}) translate(-11 -11)`,
        );
        setOpacity(check, opacity);
      }
    };

    const paint = (time: number) => {
      // a) One dot from the writer into the K, then hidden as it slides under it.
      if (time < INBOUND_END) {
        placeDot(inboundDot, inboundPath, inboundLength, easeInOut(time / TIMING.inbound));
        setOpacity(inboundDot, 1);
      } else {
        setOpacity(inboundDot, 0);
      }

      // b) The K takes the post and breathes once while it sends it on, so the
      // pulse and the split share the same beat.
      if (time >= INBOUND_END && time < PULSE_END) {
        const scale = 1 + 0.055 * Math.sin(Math.PI * ((time - INBOUND_END) / TIMING.pulse));
        hubGroup.setAttribute(
          'transform',
          `translate(${hub.x} ${hub.y}) scale(${scale.toFixed(3)}) translate(${-hub.x} ${-hub.y})`,
        );
      } else {
        hubGroup.setAttribute('transform', '');
      }

      // c) Every platform's dot leaves together and arrives together.
      if (time >= OUTBOUND_START && time < OUTBOUND_END) {
        const progress = easeInOut((time - OUTBOUND_START) / TIMING.outbound);
        laneDots.forEach((dot, index) => {
          placeDot(dot, lanePaths[index]!, lengths[index]!, progress);
          setOpacity(dot, 1);
        });
      } else if (time >= OUTBOUND_END) {
        for (const dot of laneDots) setOpacity(dot, 0);
      }

      // d) The dots are gone under the icons, so each tick scales in.
      if (time < OUTBOUND_END) {
        paintChecks(0, 0);
      } else if (time < SETTLE_END) {
        const progress = (time - OUTBOUND_END) / TIMING.settle;
        paintChecks(Math.max(0, easeOutBack(progress)), Math.min(1, progress * 2.5));
      } else if (time < HOLD_END) {
        paintChecks(1, 1);
      } else if (time < FADE_END) {
        paintChecks(1, 1 - (time - HOLD_END) / TIMING.fade);
      } else {
        paintChecks(1, 0);
      }
    };

    // Reduced motion rests on the finished state: every platform ticked.
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      paint(HOLD_END);
      return;
    }

    let elapsed = 0;
    let frame = 0;
    let last = 0;
    let onScreen = true;

    const step = (now: number) => {
      if (!last) last = now;
      elapsed = (elapsed + (now - last)) % FLOW_CYCLE;
      last = now;
      paint(elapsed);
      frame = requestAnimationFrame(step);
    };

    const start = () => {
      if (frame) return;
      last = 0;
      frame = requestAnimationFrame(step);
    };

    const stop = () => {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      last = 0;
    };

    const sync = () => {
      if (onScreen && !document.hidden) start();
      else stop();
    };

    paint(0);
    const observer = new IntersectionObserver(
      ([entry]) => {
        onScreen = entry?.isIntersecting ?? false;
        sync();
      },
      { threshold: 0.15 },
    );
    observer.observe(root);
    document.addEventListener('visibilitychange', sync);
    sync();

    return () => {
      stop();
      observer.disconnect();
      document.removeEventListener('visibilitychange', sync);
    };
  }, [containerRef, hub.x, hub.y]);
}
