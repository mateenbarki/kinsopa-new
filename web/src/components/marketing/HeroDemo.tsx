import { Check, CheckCircle2, ImageIcon } from 'lucide-react';
import { PLATFORM_CAPABILITIES, type PlatformKey } from '@kinsopa/shared';
import { PlatformIcon } from '../brand/PlatformIcon';
import { BranchLines } from './BranchLines';
import { SAMPLE_IMAGE, SAMPLE_NAME, SAMPLE_TEXT, SAMPLE_VERSIONS } from './sample';
import { useBranchDemo, type DemoStage } from './useBranchDemo';

const TARGETS: PlatformKey[] = ['instagram', 'linkedin', 'facebook', 'threads'];

/** The product demo: one composer on the left, four adapted posts on the right. */
export function HeroDemo() {
  const { ref, stage } = useBranchDemo();

  return (
    <div
      ref={ref}
      className="mx-auto w-full max-w-5xl rounded-card border border-hairline bg-demo p-2.5 text-left sm:p-4"
    >
      <div className="overflow-hidden rounded-[14px] border border-hairline bg-surface shadow-[0_20px_45px_-32px_rgba(16,19,18,0.4)]">
        <WindowBar />

        <div className="md:grid md:grid-cols-[minmax(0,1fr)_56px_minmax(0,1.05fr)] md:items-stretch">
          <Composer />

          <div className="hidden md:grid">
            <BranchLines count={TARGETS.length} stage={stage} />
          </div>

          {/* On small screens the branches collapse into a single trunk. */}
          <div className="relative pl-5 md:flex md:flex-col md:pl-0">
            <span className="absolute bottom-6 left-2 top-0 w-px bg-hairline md:hidden" aria-hidden="true">
              {stage === 'sending' ? (
                <span className="absolute -left-px top-0 h-8 w-0.5 rounded-full bg-rose" />
              ) : null}
            </span>
            <ul className="grid auto-rows-fr divide-y divide-hairline border-t border-hairline md:flex-1 md:border-t-0">
              {TARGETS.map((platform) => (
                <li key={platform} className="relative flex items-center md:py-0.5">
                  <span className="absolute -left-3 top-1/2 h-px w-3 bg-hairline md:hidden" aria-hidden="true" />
                  <PublishedRow platform={platform} stage={stage} />
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
}

function WindowBar() {
  return (
    <div className="flex items-center gap-2 border-b border-hairline bg-surface px-3.5 py-2.5">
      <span className="flex gap-1.5" aria-hidden="true">
        <span className="size-2 rounded-full bg-hairline" />
        <span className="size-2 rounded-full bg-hairline" />
        <span className="size-2 rounded-full bg-hairline" />
      </span>
      <span className="ml-1 truncate text-[11.5px] font-medium text-muted">Kinsopa — New post</span>
      <span className="ml-auto text-[11px] text-muted">4 accounts</span>
    </div>
  );
}

function Composer() {
  return (
    <div className="flex flex-col gap-3 border-b border-hairline p-3.5 md:border-b-0 md:border-r">
      <div className="flex items-center gap-2">
        <span className="size-6 shrink-0 rounded-full bg-[#c9a48a]" aria-hidden="true" />
        <span className="text-[12.5px] font-semibold text-ink">{SAMPLE_NAME}</span>
        <span className="ml-auto text-[11px] text-muted">Draft</span>
      </div>

      <div className="rounded-[10px] border border-hairline bg-surface p-3">
        <p className="text-[12.5px] leading-[1.55] text-ink">{SAMPLE_TEXT}</p>
        <div className="mt-3 flex items-center gap-2.5 rounded-[8px] border border-hairline p-1.5">
          <img src={SAMPLE_IMAGE} alt="" className="size-10 shrink-0 rounded-[6px] object-cover" />
          <div className="min-w-0">
            <p className="truncate text-[11.5px] font-medium text-ink">spring-mugs.jpg</p>
            <p className="text-[11px] text-muted">Attached photo</p>
          </div>
          <ImageIcon className="ml-auto size-3.5 shrink-0 text-muted" aria-hidden="true" />
        </div>
      </div>

      <div>
        <p className="text-[10.5px] font-semibold uppercase tracking-[0.1em] text-muted">Post to</p>
        <ul className="mt-1.5 grid grid-cols-2 gap-1.5" aria-label="Accounts selected">
          {TARGETS.map((platform) => (
            <li
              key={platform}
              className="flex items-center gap-1.5 rounded-[8px] border border-rose/25 bg-accent-soft px-2 py-1.5"
            >
              <PlatformIcon platform={platform} size={13} />
              <span className="truncate text-[11.5px] font-medium text-ink">{PLATFORM_CAPABILITIES[platform].label}</span>
              <Check className="ml-auto size-3 shrink-0 text-rose" aria-hidden="true" />
            </li>
          ))}
        </ul>
      </div>

      <div className="mt-auto flex items-center gap-2 pt-1">
        <span className="flex-1 rounded-[10px] bg-rose px-3 py-2.5 text-center text-[12.5px] font-semibold text-white">
          Publish to 4 accounts
        </span>
      </div>
    </div>
  );
}

function PublishedRow({ platform, stage }: { platform: PlatformKey; stage: DemoStage }) {
  const published = stage === 'published';
  return (
    <article className="flex w-full items-center gap-3 px-3.5 py-3">
      <PlatformIcon platform={platform} size={17} />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="text-[12px] font-semibold text-ink">{PLATFORM_CAPABILITIES[platform].label}</span>
          <span
            className={`flex items-center gap-1 text-[10.5px] font-semibold ${
              published ? 'text-deep-green' : 'text-muted'
            }`}
            aria-live="polite"
          >
            {published ? <CheckCircle2 className="size-3" aria-hidden="true" /> : null}
            {published ? 'Published' : 'Publishing…'}
          </span>
        </div>
        <p className="mt-0.5 line-clamp-2 text-[11.5px] leading-[1.45] text-muted">{SAMPLE_VERSIONS[platform]}</p>
      </div>
      <img src={SAMPLE_IMAGE} alt="" className="size-12 shrink-0 rounded-[6px] object-cover" />
    </article>
  );
}
