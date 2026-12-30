import { CheckCircle2 } from 'lucide-react';
import { PLATFORM_CAPABILITIES, type PlatformKey } from '@kinsopa/shared';
import { PlatformIcon } from '../brand/PlatformIcon';

const ROWS: PlatformKey[] = ['instagram', 'linkedin', 'facebook', 'threads'];

/** A still of the status list after a publish: every account confirmed. */
export function StatusDemo() {
  return (
    <div className="rounded-card border border-line bg-surface p-2 text-left shadow-[0_30px_60px_-40px_rgba(16,19,18,0.45)]">
      <div className="px-3 py-2.5">
        <span className="text-sm font-bold text-ink">Publishing status</span>
      </div>
      <ul className="divide-y divide-line border-t border-line">
        {ROWS.map((platform) => (
          <li key={platform} className="flex items-center gap-3 px-3 py-3">
            <PlatformIcon platform={platform} size={18} />
            <span className="text-sm font-semibold text-ink">{PLATFORM_CAPABILITIES[platform].label}</span>
            <span className="ml-auto flex items-center gap-1 text-[13px] text-deep-green">
              <CheckCircle2 className="size-4" aria-hidden="true" />
              Published
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
