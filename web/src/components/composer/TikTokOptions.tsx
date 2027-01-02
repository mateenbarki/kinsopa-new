import { Info } from 'lucide-react';
import type { PostTypeKey } from '@kinsopa/shared';
import type { Composer } from './useComposer';

/**
 * TikTok requires an explicit privacy choice and explicit consent on every post,
 * and it will not accept a post that leaves them out. Nothing here is pre-filled
 * or pre-ticked, and duet/stitch only apply to video.
 */
export function TikTokOptions({
  composer,
  postType,
}: {
  composer: Composer;
  postType: PostTypeKey;
}) {
  const { tiktok, setTiktok, selectedAccounts } = composer;
  const account = selectedAccounts.find((item) => item.platform === 'tiktok');
  if (!account) return null;

  const isVideo = postType === 'video';
  const update = (patch: Partial<typeof tiktok>) => setTiktok({ ...tiktok, ...patch });

  return (
    <section className="space-y-2.5 rounded-card border border-line bg-surface p-3" aria-label="TikTok settings">
      <div className="flex items-center gap-2">
        <h2 className="text-[12.5px] font-semibold text-ink">TikTok</h2>
        <span className="truncate text-[11.5px] text-muted">@{account.displayName}</span>
      </div>

      <label className="block space-y-1">
        <span className="block text-[11.5px] font-medium text-ink">Who can see this</span>
        <select
          value={tiktok.privacyLevel ?? ''}
          onChange={(event) => update({ privacyLevel: event.target.value || null })}
          className="w-full rounded-control border border-line bg-surface px-2.5 py-1.5 text-[12.5px] text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-deep-pink"
        >
          <option value="">Choose a privacy setting</option>
          <option value="PUBLIC_TO_EVERYONE">Everyone</option>
          <option value="MUTUAL_FOLLOW_FRIENDS">Friends</option>
          <option value="FOLLOWER_OF_CREATOR">Followers</option>
          <option value="SELF_ONLY">Only me</option>
        </select>
        <span className="block text-[11px] text-muted">
          TikTok confirms the allowed options for this account when you post. Until TikTok has reviewed
          Kinsopa, only “Only me” posts are accepted, and the TikTok account itself has to be set to
          private in the TikTok app.
        </span>
      </label>

      <fieldset className="space-y-1">
        <legend className="text-[11.5px] font-medium text-ink">Allow</legend>
        <label className="flex items-center gap-2 text-[12px] text-ink">
          <input
            type="checkbox"
            checked={tiktok.allowComment}
            onChange={(event) => update({ allowComment: event.target.checked })}
            className="size-3.5 accent-[var(--color-rose)]"
          />
          Comments
        </label>
        {isVideo ? (
          <>
            <label className="flex items-center gap-2 text-[12px] text-ink">
              <input
                type="checkbox"
                checked={tiktok.allowDuet}
                onChange={(event) => update({ allowDuet: event.target.checked })}
                className="size-3.5 accent-[var(--color-rose)]"
              />
              Duet
            </label>
            <label className="flex items-center gap-2 text-[12px] text-ink">
              <input
                type="checkbox"
                checked={tiktok.allowStitch}
                onChange={(event) => update({ allowStitch: event.target.checked })}
                className="size-3.5 accent-[var(--color-rose)]"
              />
              Stitch
            </label>
          </>
        ) : (
          <p className="text-[11px] text-muted">Duet and stitch only apply to video posts.</p>
        )}
      </fieldset>

      <fieldset className="space-y-1">
        <legend className="text-[11.5px] font-medium text-ink">Commercial content</legend>
        <label className="flex items-center gap-2 text-[12px] text-ink">
          <input
            type="checkbox"
            checked={tiktok.brandOrganic}
            onChange={(event) => update({ brandOrganic: event.target.checked })}
            className="size-3.5 accent-[var(--color-rose)]"
          />
          Your brand is being promoted
        </label>
        <label className="flex items-center gap-2 text-[12px] text-ink">
          <input
            type="checkbox"
            checked={tiktok.brandContent}
            onChange={(event) => update({ brandContent: event.target.checked })}
            className="size-3.5 accent-[var(--color-rose)]"
          />
          This is a paid partnership
        </label>
        {tiktok.disclosureNeedsReview ? (
          <p className="text-[11px] leading-snug text-muted">
            This saved post was written before Kinsopa labelled these two boxes correctly, so it was
            not carried over. Tick the one that applies, if any.
          </p>
        ) : null}
      </fieldset>

      <label className="flex items-start gap-2 rounded-row bg-canvas p-2 text-[11.5px] leading-snug text-ink">
        <input
          type="checkbox"
          checked={tiktok.consent}
          onChange={(event) => update({ consent: event.target.checked })}
          className="mt-0.5 size-3.5 accent-[var(--color-rose)]"
        />
        <span>
          By posting, you agree to TikTok’s Music Usage Confirmation and confirm you have the right to
          use the music in this video.
        </span>
      </label>

      <p className="flex items-start gap-1.5 text-[11px] text-muted">
        <Info className="mt-0.5 size-3 shrink-0" aria-hidden="true" />
        Check the TikTok preview above before posting. Kinsopa adds no watermark.
      </p>
    </section>
  );
}
