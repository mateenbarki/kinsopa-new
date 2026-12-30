import type { ReactNode } from 'react';
import { CheckCircle2 } from 'lucide-react';
import { PLATFORM_CAPABILITIES, type PlatformKey } from '@kinsopa/shared';
import { PlatformIcon } from '../brand/PlatformIcon';
import { SAMPLE_VERSIONS } from './sample';

export function Steps() {
  return (
    <ol className="grid gap-8 md:grid-cols-3 md:gap-6">
      <Step number={1} title="Connect your accounts">
        {(['instagram', 'facebook', 'linkedin'] as const).map((platform) => (
          <Row key={platform} platform={platform} detail="Connected" />
        ))}
      </Step>
      <Step number={2} title="Make each version fit">
        {(['x', 'threads'] as const).map((platform) => (
          <div key={platform} className="rounded-row border border-line bg-surface p-3">
            <div className="mb-1 flex items-center gap-2">
              <PlatformIcon platform={platform} size={14} />
              <span className="ml-auto text-[11px] tabular-nums text-muted">
                {SAMPLE_VERSIONS[platform].length} / {PLATFORM_CAPABILITIES[platform].text.maxChars}
              </span>
            </div>
            <p className="line-clamp-2 text-xs leading-5 text-ink">{SAMPLE_VERSIONS[platform]}</p>
          </div>
        ))}
      </Step>
      <Step number={3} title="Publish together">
        {(['instagram', 'facebook', 'linkedin'] as const).map((platform) => (
          <Row
            key={platform}
            platform={platform}
            detail={
              <span className="flex items-center gap-1 text-deep-green">
                <CheckCircle2 className="size-3.5" aria-hidden="true" />
                Published
              </span>
            }
          />
        ))}
      </Step>
    </ol>
  );
}

function Step({ number, title, children }: { number: number; title: string; children: ReactNode }) {
  return (
    <li>
      <div className="flex min-h-[220px] flex-col justify-center gap-2 rounded-card bg-soft p-4">{children}</div>
      <h3 className="mt-4 text-lg text-ink">
        {number}. {title}
      </h3>
    </li>
  );
}

function Row({ platform, detail }: { platform: PlatformKey; detail: ReactNode }) {
  return (
    <div className="flex items-center gap-2.5 rounded-row border border-line bg-surface px-3 py-2.5 text-xs">
      <PlatformIcon platform={platform} size={16} />
      <span className="font-semibold text-ink">{PLATFORM_CAPABILITIES[platform].label}</span>
      <span className="ml-auto text-muted">{detail}</span>
    </div>
  );
}
