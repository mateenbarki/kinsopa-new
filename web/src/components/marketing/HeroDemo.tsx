import { CheckCircle2, ImageIcon, RotateCcw } from 'lucide-react';
import { PLATFORM_CAPABILITIES, type PlatformKey } from '@kinsopa/shared';
import { PlatformIcon } from '../brand/PlatformIcon';
import { BranchLines } from './BranchLines';
import { ExampleTag } from './ExampleTag';
import { SAMPLE_IMAGE, SAMPLE_NAME, SAMPLE_TEXT, SAMPLE_VERSIONS } from './sample';
import { useBranchDemo, type DemoStage } from './useBranchDemo';

const TARGETS: PlatformKey[] = ['instagram', 'linkedin', 'facebook', 'threads'];

/** The signature visual: one post branching into its platform versions. */
export function HeroDemo() {
  const { ref, stage, run, replay } = useBranchDemo();

  return (
    <div className="relative mx-auto w-full max-w-5xl">
      <div className="hero-glow absolute inset-x-6 -top-6 bottom-6 -z-10 sm:inset-x-16" aria-hidden="true" />
      <div className="mb-3 flex items-center justify-between">
        <ExampleTag />
        <button
          type="button"
          onClick={replay}
          className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-3 py-1 text-xs font-semibold text-ink hover:bg-soft"
        >
          <RotateCcw className="size-3.5" aria-hidden="true" />
          Replay
        </button>
      </div>

      <div ref={ref} className="md:grid md:grid-cols-[minmax(0,0.85fr)_minmax(48px,0.3fr)_minmax(0,1fr)] md:items-center">
        <Composer />
        <div className="hidden self-stretch md:grid">
          <BranchLines key={run} count={TARGETS.length} stage={stage} />
        </div>

        {/* On small screens the branches collapse into a single trunk. */}
        <div className="relative pl-6 pt-5 md:pl-0 md:pt-0">
          <span className="absolute bottom-10 left-2 top-0 w-0.5 bg-ink md:hidden" aria-hidden="true">
            {stage === 'sending' ? (
              <span key={run} className="trunk-pulse brand-gradient absolute -left-[3px] h-8 w-2 rounded-full" />
            ) : null}
          </span>
          <ul className="grid auto-rows-fr gap-y-3 md:h-[500px] md:gap-y-0">
            {TARGETS.map((platform) => (
              <li key={platform} className="relative flex items-center md:py-1.5">
                <span className="absolute -left-4 top-1/2 h-0.5 w-4 bg-ink md:hidden" aria-hidden="true" />
                <Version platform={platform} stage={stage} />
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}

function Composer() {
  return (
    <div className="overflow-hidden rounded-2xl border border-line bg-surface text-left shadow-[0_30px_60px_-35px_rgba(16,19,18,0.45)]">
      <div className="flex items-center gap-2.5 px-4 py-3">
        <span className="size-8 rounded-full bg-[#c9a48a]" aria-hidden="true" />
        <span className="text-[13px] font-semibold text-ink">{SAMPLE_NAME}</span>
        <span className="ml-auto text-xs text-muted">New post</span>
      </div>
      <img src={SAMPLE_IMAGE} alt="Hand-glazed ceramic mugs on a workbench" className="aspect-[4/3] w-full object-cover" />
      <p className="px-4 py-3 text-sm leading-6 text-ink">{SAMPLE_TEXT}</p>
      <div className="flex items-center gap-2 border-t border-line px-4 py-2.5 text-xs text-muted">
        <ImageIcon className="size-4" aria-hidden="true" />1 photo
        <span className="ml-auto flex gap-2" aria-label="Publishing to four accounts">
          {TARGETS.map((platform) => (
            <PlatformIcon key={platform} platform={platform} size={14} />
          ))}
        </span>
      </div>
    </div>
  );
}

/** Each card echoes its platform's shape: where the photo sits and how text flows. */
const SHAPES: Partial<Record<PlatformKey, { frame: string; photo: string }>> = {
  instagram: { frame: 'flex-row', photo: 'aspect-square w-[84px] rounded-lg' },
  linkedin: { frame: 'flex-row-reverse', photo: 'h-[68px] w-[104px] rounded-sm' },
  facebook: { frame: 'flex-col', photo: 'h-9 w-full rounded-md' },
  threads: { frame: 'flex-row-reverse', photo: 'h-[84px] w-[66px] rounded-xl' },
};

function Version({ platform, stage }: { platform: PlatformKey; stage: DemoStage }) {
  const shape = SHAPES[platform]!;
  return (
    <article className="w-full rounded-2xl border border-line bg-surface px-3 py-2.5 text-left shadow-[0_16px_36px_-28px_rgba(16,19,18,0.5)]">
      <header className="mb-1.5 flex items-center gap-2">
        <PlatformIcon platform={platform} size={16} />
        <span className="text-[12.5px] font-semibold text-ink">{PLATFORM_CAPABILITIES[platform].label}</span>
        <span
          className={`ml-auto flex items-center gap-1 text-[11px] font-semibold text-deep-green transition-opacity ${stage === 'published' ? 'opacity-100' : 'opacity-0'}`}
          aria-live="polite"
        >
          <CheckCircle2 className="size-3.5" aria-hidden="true" />
          {stage === 'published' ? 'Published' : ''}
        </span>
      </header>
      <div className={`flex gap-2.5 ${shape.frame}`}>
        <img src={SAMPLE_IMAGE} alt="" className={`shrink-0 object-cover ${shape.photo}`} />
        <p className={`min-w-0 flex-1 text-[11.5px] leading-[1.5] text-ink ${platform === 'facebook' ? 'line-clamp-1' : 'line-clamp-4'}`}>
          {SAMPLE_VERSIONS[platform]}
        </p>
      </div>
    </article>
  );
}
