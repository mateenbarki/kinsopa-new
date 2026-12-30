import { useId, useRef } from 'react';
import { PLATFORM_CAPABILITIES, type PlatformKey } from '@kinsopa/shared';
import { LOGO_PATH, LOGO_VIEWBOX } from '../brand/logoPath';
import { INSTAGRAM_STOPS, PLATFORM_COLORS } from '../brand/PlatformIcon';
import { PLATFORM_PATHS } from '../brand/platformPaths';
import { useFlowTimeline } from './useFlowTimeline';

const TARGETS: PlatformKey[] = [
  'instagram',
  'linkedin',
  'facebook',
  'tiktok',
  'youtube',
  'threads',
  'pinterest',
];

const USER = { x: 52, y: 212, r: 22 };
const HUB = { x: 190, y: 212, r: 32 };
const LANE_X = 330;
const LANE_TOP = 44;
const LANE_GAP = 56;
/** 8px across at the diagram's desktop size (400 units wide, drawn at ~504px). */
const DOT_R = 3.2;

const laneY = (index: number) => LANE_TOP + index * LANE_GAP;

const userToHub = `M ${USER.x + USER.r} ${USER.y} H ${HUB.x - HUB.r}`;
/** The same line carried on to the middle of the K, so the dot slips underneath it. */
const userToHubMotion = `M ${USER.x + USER.r} ${USER.y} H ${HUB.x}`;
const hubToLane = (y: number, endX: number) =>
  `M ${HUB.x + HUB.r} ${HUB.y} C 250 ${HUB.y}, 268 ${y}, ${endX} ${y}`;

/**
 * One post leaving the writer, passing through Kinsopa and arriving at every
 * platform. A single timeline carries a dot in, pulses the K, sends one dot per
 * platform and ticks each icon; it pauses off screen or in a hidden tab, and
 * reduced motion rests on the finished state.
 */
export function FlowDiagram() {
  const containerRef = useRef<HTMLDivElement>(null);
  // A clean, per-diagram id so the gradient survives several icons on one page.
  const instagramGradient = `diagram-instagram-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  useFlowTimeline(containerRef, HUB);

  return (
    <div ref={containerRef} className="rounded-[24px] bg-soft p-4 sm:p-8">
      <svg
        viewBox="0 0 400 424"
        role="img"
        aria-label={`A post travels from you through Kinsopa to ${TARGETS.map(
          (key) => PLATFORM_CAPABILITIES[key].label,
        ).join(', ')}.`}
        className="h-auto w-full"
      >
        <defs>
          <filter id="flow-shadow" x="-60%" y="-60%" width="220%" height="220%">
            <feDropShadow dx="0" dy="4" stdDeviation="6" floodColor="#1f2433" floodOpacity="0.12" />
          </filter>
          <linearGradient id={instagramGradient} x1="0" y1="1" x2="1" y2="0">
            {INSTAGRAM_STOPS.map((stop) => (
              <stop key={stop.offset} offset={stop.offset} stopColor={stop.color} />
            ))}
          </linearGradient>
        </defs>

        {/* Thin grey lines: the writer to Kinsopa, Kinsopa to each platform. */}
        <path d={userToHub} fill="none" stroke="#e7e8ec" strokeWidth="2" strokeLinecap="round" />
        {TARGETS.map((key, index) => (
          <path
            key={`line-${key}`}
            d={hubToLane(laneY(index), LANE_X - 24)}
            fill="none"
            stroke="#e7e8ec"
            strokeWidth="2"
            strokeLinecap="round"
          />
        ))}

        {/* The routes the dots follow, measured but never painted. */}
        <path data-flow="inbound-path" d={userToHubMotion} fill="none" stroke="none" />
        {TARGETS.map((key, index) => (
          <path
            key={`route-${key}`}
            data-flow="lane-path"
            d={hubToLane(laneY(index), LANE_X)}
            fill="none"
            stroke="none"
          />
        ))}

        {/* The dots, behind every circle so they disappear under the icons. */}
        <circle data-flow="inbound-dot" r={DOT_R} fill="#f72d6b" style={{ opacity: 0 }} />
        {TARGETS.map((key) => (
          <circle
            key={`dot-${key}`}
            data-flow="lane-dot"
            r={DOT_R}
            fill="#f72d6b"
            style={{ opacity: 0 }}
          />
        ))}

        {/* The writer. */}
        <circle cx={USER.x} cy={USER.y} r={USER.r} fill="#ffffff" filter="url(#flow-shadow)" />
        <g
          transform={`translate(${USER.x - 10} ${USER.y - 10}) scale(0.83)`}
          fill="none"
          stroke="#5b6170"
          strokeWidth="1.8"
          strokeLinecap="round"
        >
          <circle cx="12" cy="8" r="3.6" />
          <path d="M5 20c0-3.3 3.1-6 7-6s7 2.7 7 6" />
        </g>

        {/* Kinsopa, the bridge in the middle. */}
        <g data-flow="hub">
          <circle cx={HUB.x} cy={HUB.y} r={HUB.r} fill="#ffffff" filter="url(#flow-shadow)" />
          <svg x={HUB.x - 20} y={HUB.y - 20} width="40" height="40" viewBox={LOGO_VIEWBOX}>
            <path d={LOGO_PATH} fill="#f72d6b" />
          </svg>
        </g>

        {/* The platforms, each with a tick that lands once the post arrives. */}
        {TARGETS.map((key, index) => {
          const y = laneY(index);
          return (
            <g key={key}>
              <circle cx={LANE_X} cy={y} r="24" fill="#ffffff" filter="url(#flow-shadow)" />
              <svg x={LANE_X - 11} y={y - 11} width="22" height="22" viewBox="0 0 24 24">
                <path
                  d={PLATFORM_PATHS[key]}
                  fill={key === 'instagram' ? `url(#${instagramGradient})` : PLATFORM_COLORS[key]}
                />
              </svg>
              <g transform={`translate(${LANE_X + 6} ${y - 28})`}>
                <g data-flow="check" style={{ opacity: 0 }}>
                  <circle cx="11" cy="11" r="11" fill="#ffffff" stroke="#e7e8ec" strokeWidth="1" />
                  <path
                    d="M6 11.5 L9.5 15 L16 7"
                    fill="none"
                    stroke="#2ebd7a"
                    strokeWidth="2.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </g>
              </g>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
