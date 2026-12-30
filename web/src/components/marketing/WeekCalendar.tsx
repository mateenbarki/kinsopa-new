import { CalendarDays } from 'lucide-react';
import type { PlatformKey } from '@kinsopa/shared';
import { PLATFORM_COLORS, PlatformIcon } from '../brand/PlatformIcon';

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const SLOTS = 3;

interface Entry {
  day: number;
  slot: number;
  platform: PlatformKey;
  time: string;
}

/** One post per day, sitting in a morning, midday or evening slot. */
const WEEK: Entry[] = [
  { day: 0, slot: 0, platform: 'instagram', time: '9am' },
  { day: 1, slot: 1, platform: 'linkedin', time: '1pm' },
  { day: 2, slot: 0, platform: 'youtube', time: '8am' },
  { day: 3, slot: 2, platform: 'facebook', time: '5pm' },
  { day: 4, slot: 1, platform: 'tiktok', time: '12pm' },
  { day: 5, slot: 0, platform: 'threads', time: '10am' },
  { day: 6, slot: 2, platform: 'pinterest', time: '6pm' },
];

/** A clean week: three slots a day, with the platform a post goes to. */
export function WeekCalendar() {
  return (
    <div className="rounded-[24px] border border-line bg-white p-4 shadow-[0_24px_60px_-40px_rgba(31,36,51,0.45)] sm:p-6">
      <div className="flex items-center justify-between gap-3 border-b border-line pb-3">
        <p className="text-[15px] font-bold text-ink">This week</p>
        <span className="inline-flex items-center gap-1.5 text-[13px] text-muted">
          <CalendarDays className="size-4" aria-hidden="true" />
          Three slots a day
        </span>
      </div>

      <div className="mt-3 grid grid-cols-5 gap-1.5 sm:grid-cols-7 sm:gap-2">
        {DAYS.map((day, index) => (
          <div key={day} className={index > 4 ? 'hidden sm:block' : ''}>
            <p className="text-center text-[11px] font-bold uppercase tracking-[0.08em] text-muted">
              {day}
            </p>
            <div className="mt-1.5 flex flex-col gap-1.5">
              {Array.from({ length: SLOTS }, (_, slot) => {
                const entry = WEEK.find((item) => item.day === index && item.slot === slot);
                return (
                  <div
                    key={slot}
                    className="flex min-h-[56px] items-center justify-center rounded-[10px] border border-dashed border-line bg-soft/60 p-1"
                  >
                    {entry ? <Chip entry={entry} /> : null}
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function Chip({ entry }: { entry: Entry }) {
  return (
    <span
      className="flex w-full flex-col items-center gap-1 rounded-[8px] border border-line bg-white px-1 py-1.5 shadow-sm"
      style={{ borderLeftWidth: 4, borderLeftColor: PLATFORM_COLORS[entry.platform] }}
    >
      <PlatformIcon platform={entry.platform} size={15} />
      <span className="text-[10px] font-semibold leading-none text-muted">{entry.time}</span>
    </span>
  );
}
