import { PLATFORM_CAPABILITIES, type PlatformKey } from '@kinsopa/shared';
import { LOGO_PATH, LOGO_VIEWBOX } from '../brand/logoPath';
import { PLATFORM_COLORS } from '../brand/PlatformIcon';
import { PLATFORM_PATHS } from '../brand/platformPaths';

const TARGETS: PlatformKey[] = ['x', 'instagram', 'linkedin', 'facebook', 'tiktok'];

const USER = { x: 56, y: 170, r: 24 };
const HUB = { x: 196, y: 170, r: 34 };
const LANE_X = 330;
const laneY = (index: number) => 40 + index * 65;

const userToHub = `M ${USER.x + USER.r} ${USER.y} H ${HUB.x - HUB.r}`;
const hubToLane = (y: number) =>
  `M ${HUB.x + HUB.r} ${HUB.y} C 262 ${HUB.y}, 272 ${y}, ${LANE_X - 24} ${y}`;

/**
 * One post leaving the writer, passing through Kinsopa and arriving at five
 * platforms. A pink pulse runs the route every four seconds, then each platform
 * ticks; reduced motion rests on the finished state.
 */
export function FlowDiagram() {
  return (
    <div className="rounded-[24px] bg-soft p-4 sm:p-8">
      <svg
        viewBox="0 0 400 340"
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
        </defs>

        {/* Thin grey lines: the writer to Kinsopa, Kinsopa to each platform. */}
        <path d={userToHub} fill="none" stroke="#e7e8ec" strokeWidth="2" strokeLinecap="round" />
        {TARGETS.map((key, index) => (
          <path
            key={`line-${key}`}
            d={hubToLane(laneY(index))}
            fill="none"
            stroke="#e7e8ec"
            strokeWidth="2"
            strokeLinecap="round"
          />
        ))}

        {/* The pink dot: into Kinsopa, then out to every platform. */}
        <path
          d={userToHub}
          pathLength={100}
          fill="none"
          stroke="#f72d6b"
          strokeWidth="6"
          strokeLinecap="round"
          strokeDasharray="9 91"
          className="flow-pulse"
        />
        {TARGETS.map((key, index) => (
          <path
            key={`pulse-${key}`}
            d={hubToLane(laneY(index))}
            pathLength={100}
            fill="none"
            stroke="#f72d6b"
            strokeWidth="6"
            strokeLinecap="round"
            strokeDasharray="9 91"
            className="flow-pulse"
            style={{ animationDelay: '0.55s' }}
          />
        ))}

        {/* The writer. */}
        <circle
          cx={USER.x}
          cy={USER.y}
          r={USER.r}
          fill="#ffffff"
          filter="url(#flow-shadow)"
        />
        <g transform={`translate(${USER.x - 10} ${USER.y - 10}) scale(0.83)`} fill="none" stroke="#5b6170" strokeWidth="1.8" strokeLinecap="round">
          <circle cx="12" cy="8" r="3.6" />
          <path d="M5 20c0-3.3 3.1-6 7-6s7 2.7 7 6" />
        </g>

        {/* Kinsopa, the bridge in the middle. */}
        <circle cx={HUB.x} cy={HUB.y} r={HUB.r} fill="#ffffff" filter="url(#flow-shadow)" />
        <svg x={HUB.x - 21} y={HUB.y - 21} width="42" height="42" viewBox={LOGO_VIEWBOX}>
          <path d={LOGO_PATH} fill="#f72d6b" />
        </svg>

        {/* The platforms, with a tick once the post lands. */}
        {TARGETS.map((key, index) => {
          const y = laneY(index);
          return (
            <g key={key}>
              <circle cx={LANE_X} cy={y} r="24" fill="#ffffff" filter="url(#flow-shadow)" />
              <svg x={LANE_X - 11} y={y - 11} width="22" height="22" viewBox="0 0 24 24">
                <path d={PLATFORM_PATHS[key]} fill={PLATFORM_COLORS[key]} />
              </svg>
              <g transform={`translate(${LANE_X + 6} ${y - 28})`}>
                <g className="flow-check">
                  <circle cx="11" cy="11" r="11" fill="#ffffff" stroke="#e7e8ec" strokeWidth="1" />
                  <path
                    d="M6 11.5 L9.5 15 L16 7"
                    fill="none"
                    stroke="#f72d6b"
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
