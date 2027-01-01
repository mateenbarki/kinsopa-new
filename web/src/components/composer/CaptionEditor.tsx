import { useState } from 'react';
import { History, SlidersHorizontal } from 'lucide-react';
import { PLATFORM_CAPABILITIES, type PlatformKey, type PostTypeKey } from '@kinsopa/shared';
import type { Composer } from './useComposer';

/**
 * The caption: one main text, optional per-platform versions, and a shortcut to
 * reuse something written before. Stories have no caption field at all.
 */
export function CaptionEditor({
  composer,
  postType,
  pastCaptions,
}: {
  composer: Composer;
  postType: PostTypeKey;
  pastCaptions: string[];
}) {
  const { caption, setCaption, perAccount, setPerAccountCaption, selectedAccounts, captionLimitFor } = composer;
  const [showPlatforms, setShowPlatforms] = useState(() => Object.keys(perAccount).length > 0);
  const [showHistory, setShowHistory] = useState(false);

  if (postType === 'story') {
    return (
      <div className="rounded-card border border-line bg-canvas px-4 py-3 text-[12.5px] text-muted">
        Stories don’t take a caption. Add the text you want on the image itself before uploading.
      </div>
    );
  }

  const limits = selectedAccounts.map((account) => ({
    account,
    limit: captionLimitFor(account.platform as PlatformKey),
  }));
  const tightest = limits.sort((a, b) => a.limit - b.limit)[0];
  const activeLimit = tightest?.limit ?? 2200;
  const overLimit = caption.length > activeLimit;

  return (
    <div className="space-y-2">
      <div className="rounded-card border border-line bg-surface">
        <div className="flex items-center justify-between gap-2 px-3 pt-2.5">
          <span className="text-[12px] font-semibold text-ink">Main caption</span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setShowHistory((value) => !value)}
              className="flex items-center gap-1 rounded-control px-2 py-1 text-[11.5px] font-medium text-muted hover:bg-soft hover:text-ink"
            >
              <History className="size-3.5" aria-hidden="true" />
              Past captions
            </button>
            <button
              type="button"
              onClick={() => setShowPlatforms((value) => !value)}
              aria-pressed={showPlatforms}
              className={`flex items-center gap-1 rounded-control px-2 py-1 text-[11.5px] font-medium ${
                showPlatforms ? 'bg-accent-soft text-ink' : 'text-muted hover:bg-soft hover:text-ink'
              }`}
            >
              <SlidersHorizontal className="size-3.5" aria-hidden="true" />
              Platform captions
            </button>
          </div>
        </div>

        {showHistory && pastCaptions.length > 0 ? (
          <ul className="mx-3 mt-2 max-h-40 space-y-1 overflow-y-auto rounded-row bg-canvas p-1.5">
            {pastCaptions.map((text, index) => (
              <li key={`${index}-${text.slice(0, 12)}`}>
                <button
                  type="button"
                  onClick={() => {
                    setCaption(text);
                    setShowHistory(false);
                  }}
                  className="w-full rounded-row px-2 py-1.5 text-left text-[12px] leading-snug text-ink hover:bg-surface"
                >
                  <span className="line-clamp-2">{text}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : null}

        <label className="block px-3 pb-1 pt-2">
          <span className="sr-only">Caption</span>
          <textarea
            value={caption}
            onChange={(event) => setCaption(event.target.value)}
            placeholder="What do you want to say?"
            rows={7}
            className="w-full resize-y rounded-row border-0 bg-transparent p-0 text-[13.5px] leading-6 text-ink placeholder:text-muted/70 focus-visible:outline-none"
          />
        </label>
        <div className="flex items-center justify-between border-t border-line px-3 py-1.5 text-[11px]">
          <span className={overLimit ? 'font-semibold text-[#a3231f]' : 'text-muted'}>
            {caption.length.toLocaleString('en-US')} / {activeLimit.toLocaleString('en-US')}
            {tightest
              ? ` for ${PLATFORM_CAPABILITIES[tightest.account.platform as PlatformKey]?.shortLabel ?? tightest.account.displayName}`
              : ''}
          </span>
          {showHistory && pastCaptions.length === 0 ? (
            <span className="text-muted">No earlier captions yet.</span>
          ) : null}
        </div>
      </div>

      {showPlatforms && selectedAccounts.length > 0 ? (
        <ul className="space-y-2">
          {selectedAccounts.map((account) => {
            const platform = account.platform as PlatformKey;
            const value = perAccount[account.id];
            const limit = captionLimitFor(platform);
            return (
              <li key={account.id} className="rounded-card border border-line bg-surface p-2.5">
                <div className="mb-1 flex items-center justify-between gap-2">
                  <span className="text-[12px] font-semibold text-ink">
                    {PLATFORM_CAPABILITIES[platform]?.shortLabel ?? account.platform} · {account.displayName}
                  </span>
                  {value !== undefined ? (
                    <button
                      type="button"
                      onClick={() => setPerAccountCaption(account.id, null)}
                      className="text-[11.5px] font-semibold text-rose hover:text-rose-hover"
                    >
                      Use main caption
                    </button>
                  ) : null}
                </div>
                <textarea
                  value={value ?? caption}
                  onChange={(event) => setPerAccountCaption(account.id, event.target.value)}
                  rows={3}
                  aria-label={`Caption for ${account.displayName}`}
                  className="w-full resize-y rounded-row border border-line bg-canvas p-2 text-[12.5px] leading-5 text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-deep-pink"
                />
                <p
                  className={`mt-1 text-[11px] ${(value ?? caption).length > limit ? 'font-semibold text-[#a3231f]' : 'text-muted'}`}
                >
                  {(value ?? caption).length.toLocaleString('en-US')} / {limit.toLocaleString('en-US')}
                </p>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
