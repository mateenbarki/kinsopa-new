import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Loader2, XCircle } from 'lucide-react';
import { PLATFORM_CAPABILITIES, type PlatformKey } from '@kinsopa/shared';
import { PlatformIcon } from '../brand/PlatformIcon';
import { ExampleTag } from './ExampleTag';
import { SAMPLE_VERSIONS } from './sample';

const ROWS: PlatformKey[] = ['instagram', 'linkedin', 'facebook', 'threads'];
const FAILING: PlatformKey = 'facebook';

export function StatusDemo() {
  const [retry, setRetry] = useState<'failed' | 'sending' | 'published'>('failed');
  const [open, setOpen] = useState<PlatformKey | null>(null);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  return (
    <div className="rounded-2xl border border-line bg-surface p-2 text-left shadow-[0_30px_60px_-40px_rgba(16,19,18,0.45)]">
      <div className="flex items-center justify-between px-3 py-2.5">
        <span className="text-sm font-bold text-ink">Publishing status</span>
        <ExampleTag />
      </div>
      <ul className="divide-y divide-line border-t border-line">
        {ROWS.map((platform) => {
          const state = platform === FAILING ? retry : 'published';
          return (
            <li key={platform} className="px-3 py-3">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <PlatformIcon platform={platform} size={18} />
                <span className="text-sm font-semibold text-ink">{PLATFORM_CAPABILITIES[platform].label}</span>
                <span className="ml-auto flex items-center gap-3 text-[13px]" aria-live="polite">
                  {state === 'published' ? (
                    <>
                      <span className="flex items-center gap-1 text-deep-green">
                        <CheckCircle2 className="size-4" aria-hidden="true" />
                        Published
                      </span>
                      <button
                        type="button"
                        aria-expanded={open === platform}
                        onClick={() => setOpen(open === platform ? null : platform)}
                        className="font-semibold text-ink underline underline-offset-2"
                      >
                        View post
                      </button>
                    </>
                  ) : state === 'sending' ? (
                    <span className="flex items-center gap-1 text-muted">
                      <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                      Retrying
                    </span>
                  ) : (
                    <>
                      <span className="flex items-center gap-1 text-[#a3231f]">
                        <XCircle className="size-4" aria-hidden="true" />
                        Failed
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setRetry('sending');
                          timer.current = window.setTimeout(() => setRetry('published'), 900);
                        }}
                        className="rounded-control bg-ink px-3 py-1.5 font-semibold text-white"
                      >
                        Retry
                      </button>
                    </>
                  )}
                </span>
              </div>
              {state === 'failed' ? (
                <p className="mt-1.5 pl-[30px] text-xs text-muted">The connection timed out before the post was sent.</p>
              ) : null}
              {open === platform ? (
                <p className="mt-2 rounded-lg bg-soft p-3 text-xs leading-5 text-ink">{SAMPLE_VERSIONS[platform]}</p>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
