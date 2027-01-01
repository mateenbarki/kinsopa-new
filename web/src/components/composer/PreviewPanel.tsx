import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Clock, Send } from 'lucide-react';
import { PLATFORM_CAPABILITIES, type PlatformKey, type PostTypeKey } from '@kinsopa/shared';
import { PostPreview } from '../preview/PostPreview';
import { PlatformIcon } from '../brand/PlatformIcon';
import { Button } from '../ui/Button';
import { TIME_ZONES, formatInZone } from '../../lib/schedule';
import type { Composer } from './useComposer';

/**
 * The right column: what the media looks like, what each platform will show, when
 * it goes out, and the buttons — which stay disabled with a visible reason until
 * the post is actually publishable.
 */
export function PreviewPanel({
  composer,
  postType,
  brandName,
  publishing,
  saving,
  onPublish,
  onSaveDraft,
}: {
  composer: Composer;
  postType: PostTypeKey;
  brandName: string;
  publishing: boolean;
  saving: boolean;
  onPublish: () => void;
  onSaveDraft: () => void;
}) {
  const { media, selectedAccounts, schedule, setSchedule, blockReason, scheduledInstant, issues } = composer;
  const [index, setIndex] = useState(0);
  const [platform, setPlatform] = useState<PlatformKey | null>(null);

  useEffect(() => {
    setIndex((current) => Math.min(current, Math.max(0, media.length - 1)));
  }, [media.length]);

  const platforms = [...new Set(selectedAccounts.map((account) => account.platform as PlatformKey))];
  const activePlatform: PlatformKey | null =
    platform && platforms.includes(platform) ? platform : (platforms[0] ?? null);
  const activeAccount =
    selectedAccounts.find((account) => account.platform === activePlatform) ?? selectedAccounts[0];

  const current = media[index];
  const previewMedia = media.map((item) => ({ kind: item.kind, url: item.previewUrl }));

  return (
    <div className="space-y-3">
      <section className="rounded-card border border-line bg-surface p-3" aria-label="Media preview">
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-[12px] font-semibold text-ink">Media preview</h2>
          {media.length > 1 ? (
            <span className="text-[11px] text-muted">
              {index + 1} / {media.length}
            </span>
          ) : null}
        </div>
        <div className="relative overflow-hidden rounded-row bg-canvas">
          <div className={postType === 'story' ? 'aspect-[9/16]' : 'aspect-square'}>
            {current?.previewUrl && current.kind === 'image' ? (
              <img src={current.previewUrl} alt="" className="size-full object-contain" />
            ) : current?.previewUrl && current.kind === 'video' ? (
              <video src={current.previewUrl} className="size-full object-contain" muted controls playsInline />
            ) : (
              <div className="flex size-full items-center justify-center px-4 text-center text-[12px] text-muted">
                {current ? 'Uploading…' : 'Add media to see it here.'}
              </div>
            )}
          </div>
          {media.length > 1 ? (
            <>
              <button
                type="button"
                onClick={() => setIndex((value) => Math.max(0, value - 1))}
                disabled={index === 0}
                aria-label="Previous media"
                className="absolute left-1 top-1/2 -translate-y-1/2 rounded-full bg-white/85 p-1 text-ink shadow disabled:opacity-40"
              >
                <ChevronLeft className="size-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => setIndex((value) => Math.min(media.length - 1, value + 1))}
                disabled={index === media.length - 1}
                aria-label="Next media"
                className="absolute right-1 top-1/2 -translate-y-1/2 rounded-full bg-white/85 p-1 text-ink shadow disabled:opacity-40"
              >
                <ChevronRight className="size-4" aria-hidden="true" />
              </button>
            </>
          ) : null}
        </div>
        {current ? (
          <p className="mt-1.5 truncate text-[11px] text-muted">{current.fileName}</p>
        ) : null}
      </section>

      <section className="rounded-card border border-line bg-surface p-3" aria-label="Platform preview">
        <div className="mb-2 flex flex-wrap items-center gap-1">
          {platforms.length > 0 ? (
            platforms.map((key) => (
              <button
                key={key}
                type="button"
                aria-pressed={activePlatform === key}
                aria-label={`Preview for ${PLATFORM_CAPABILITIES[key].label}`}
                onClick={() => setPlatform(key)}
                className={`rounded-control border p-1.5 transition-colors ${
                  activePlatform === key ? 'border-rose bg-accent-soft' : 'border-transparent hover:bg-soft'
                }`}
              >
                <PlatformIcon platform={key} size={16} />
              </button>
            ))
          ) : (
            <span className="text-[11.5px] text-muted">Pick an account to see its preview.</span>
          )}
        </div>

        {activePlatform ? (
          <PostPreview
            platform={activePlatform}
            name={activeAccount?.displayName ?? brandName}
            avatarUrl={activeAccount?.avatarUrl ?? null}
            text={composer.perAccount[activeAccount?.id ?? ''] ?? composer.caption}
            media={previewMedia}
            mediaIndex={index}
            postType={postType}
          />
        ) : null}

        {platforms.length > 1 ? (
          <ul className="mt-2 space-y-1">
            {selectedAccounts
              .filter((account) => (issues.get(account.id) ?? []).length > 0)
              .map((account) => (
                <li key={account.id} className="text-[11px] leading-snug text-[#a3231f]">
                  {PLATFORM_CAPABILITIES[account.platform as PlatformKey]?.shortLabel}:{' '}
                  {(issues.get(account.id) ?? [])[0]?.message}
                </li>
              ))}
          </ul>
        ) : null}
      </section>

      <section className="rounded-card border border-line bg-surface p-3" aria-label="Schedule">
        <div className="flex items-center justify-between">
          <span className="flex items-center gap-1.5 text-[12px] font-semibold text-ink">
            <Clock className="size-3.5" aria-hidden="true" />
            Schedule
          </span>
          <label className="inline-flex cursor-pointer items-center gap-2">
            <span className="sr-only">Schedule this post</span>
            <input
              type="checkbox"
              checked={schedule.enabled}
              onChange={(event) => setSchedule({ ...schedule, enabled: event.target.checked })}
              className="peer sr-only"
            />
            <span className="relative h-5 w-9 rounded-full bg-line transition-colors peer-checked:bg-rose peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-deep-pink">
              <span
                className={`absolute top-0.5 size-4 rounded-full bg-white transition-all ${schedule.enabled ? 'left-4.5' : 'left-0.5'}`}
              />
            </span>
          </label>
        </div>

        {schedule.enabled ? (
          <div className="mt-2 space-y-2">
            <div className="grid grid-cols-2 gap-2">
              <label className="block">
                <span className="mb-1 block text-[11px] font-medium text-ink">Date</span>
                <input
                  type="date"
                  value={schedule.date}
                  onChange={(event) => setSchedule({ ...schedule, date: event.target.value })}
                  className="w-full rounded-control border border-line bg-surface px-2 py-1.5 text-[12.5px] text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-deep-pink"
                />
              </label>
              <label className="block">
                <span className="mb-1 block text-[11px] font-medium text-ink">Time</span>
                <input
                  type="time"
                  value={schedule.time}
                  onChange={(event) => setSchedule({ ...schedule, time: event.target.value })}
                  className="w-full rounded-control border border-line bg-surface px-2 py-1.5 text-[12.5px] text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-deep-pink"
                />
              </label>
            </div>
            <label className="block">
              <span className="mb-1 block text-[11px] font-medium text-ink">Time zone</span>
              <select
                value={schedule.timeZone}
                onChange={(event) => setSchedule({ ...schedule, timeZone: event.target.value })}
                className="w-full rounded-control border border-line bg-surface px-2 py-1.5 text-[12.5px] text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-deep-pink"
              >
                {TIME_ZONES.map((zone) => (
                  <option key={zone} value={zone}>
                    {zone.replace(/_/g, ' ')}
                  </option>
                ))}
              </select>
            </label>
            {scheduledInstant ? (
              <p className="text-[11px] text-muted">
                Goes out {formatInZone(scheduledInstant.toISOString(), schedule.timeZone)}.
              </p>
            ) : null}
          </div>
        ) : null}

        <div className="mt-3 space-y-1.5">
          <Button
            onClick={onPublish}
            loading={publishing}
            disabled={Boolean(blockReason) || saving}
            icon={<Send className="size-4" aria-hidden="true" />}
            className="w-full"
          >
            {schedule.enabled ? 'Schedule' : 'Post now'}
          </Button>
          <Button variant="secondary" onClick={onSaveDraft} loading={saving} className="w-full">
            Save to drafts
          </Button>
          {blockReason ? (
            <p className="text-center text-[11px] leading-snug text-muted" role="status">
              {blockReason}
            </p>
          ) : null}
        </div>
      </section>
    </div>
  );
}
