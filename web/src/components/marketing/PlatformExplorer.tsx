import { useState } from 'react';
import { PLATFORM_CAPABILITIES, PLATFORM_DISPLAY_ORDER, type PlatformKey } from '@kinsopa/shared';
import { PlatformIcon } from '../brand/PlatformIcon';
import { PostPreview } from '../preview/PostPreview';
import { ExampleTag } from './ExampleTag';
import { SAMPLE_IMAGE, SAMPLE_NAME, SAMPLE_VERSIONS } from './sample';

const LAYOUT_NOTES: Record<PlatformKey, string> = {
  x: 'Short text first, then a wide image.',
  instagram: 'The photo leads; the caption sits underneath and folds after a few lines.',
  linkedin: 'Text comes first and folds behind “see more”.',
  facebook: 'Text above a large photo.',
  tiktok: 'Full-height video or photos with the caption on top.',
  youtube: 'Video only, with your first line as the title.',
  threads: 'A conversational thread with a narrower photo.',
  pinterest: 'A tall image with a short title.',
};

export function PlatformExplorer() {
  const [active, setActive] = useState<PlatformKey>('instagram');
  const capability = PLATFORM_CAPABILITIES[active];
  const length = SAMPLE_VERSIONS[active].length;

  return (
    <div>
      <div role="tablist" aria-label="Platforms" className="flex flex-wrap justify-center gap-2">
        {PLATFORM_DISPLAY_ORDER.map((key) => {
          const selected = key === active;
          return (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => setActive(key)}
              className={`flex items-center gap-2 rounded-control border px-3.5 py-2 text-[13px] font-semibold transition-colors ${
                selected
                  ? 'brand-gradient border-transparent text-ink shadow-[0_8px_18px_-12px_rgba(242,92,154,0.65)]'
                  : 'border-line bg-surface text-muted hover:bg-soft hover:text-ink'
              }`}
            >
              <PlatformIcon platform={key} size={16} />
              {PLATFORM_CAPABILITIES[key].label}
              {PLATFORM_CAPABILITIES[key].live ? null : (
                <span className="text-[10px] font-medium uppercase tracking-wide text-ink/70">Soon</span>
              )}
            </button>
          );
        })}
      </div>

      <div role="tabpanel" className="mt-8 grid items-start gap-8 rounded-card bg-soft p-5 sm:p-10 md:grid-cols-[1fr_minmax(0,380px)]">
        <div className="md:pt-6">
          <ExampleTag />
          <h3 className="mt-4 text-2xl text-ink">{capability.label}</h3>
          <p className="mt-2 max-w-sm text-muted">{LAYOUT_NOTES[active]}</p>
          <dl className="mt-6 max-w-sm divide-y divide-line text-sm">
            <Fact label="Caption limit" value={`${capability.text.maxChars.toLocaleString()} characters`} />
            <Fact label="This caption" value={`${length} characters`} />
            <Fact label="Text-only posts" value={capability.media.allowsTextOnly ? 'Yes' : 'No, needs media'} />
            <Fact label="Links" value={capability.text.supportsLinks ? 'Supported' : 'Not clickable'} />
          </dl>
        </div>
        <div className="mx-auto w-full max-w-[380px]">
          <PostPreview platform={active} name={SAMPLE_NAME} text={SAMPLE_VERSIONS[active]} image={SAMPLE_IMAGE} />
        </div>
      </div>
    </div>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-4 py-2.5">
      <dt className="text-muted">{label}</dt>
      <dd className="text-right font-semibold text-ink">{value}</dd>
    </div>
  );
}
