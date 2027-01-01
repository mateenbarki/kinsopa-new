import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  PLATFORM_CAPABILITIES,
  POST_TYPE_SHAPES,
  checkTarget,
  captionLimitFor,
  mediaRuleFor,
  supportsPostType,
  type MediaFacts,
  type PlatformKey,
  type PostDTO,
  type PostTypeKey,
  type SocialAccountDTO,
  type TargetIssue,
} from '@kinsopa/shared';
import type { PublishPostPayload } from '../../lib/queries';
import { kindForFile, uploadFile } from '../../lib/media';
import { browserTimeZone, todayInZone, zonedDateTimeToInstant } from '../../lib/schedule';

export interface ComposerMediaItem {
  id: string;
  assetId: string | null;
  kind: 'image' | 'video';
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  durationSec: number | null;
  previewUrl: string | null;
  /** 0–100 while the file travels to the store. */
  progress: number;
  status: 'uploading' | 'ready' | 'failed';
  error: string | null;
  fit: 'crop' | 'pad' | null;
  /** Kept so a failed upload can be retried without asking for the file again. */
  file?: File;
}

export interface TikTokSettings {
  /** Null until the user picks one: TikTok requires an explicit choice. */
  privacyLevel: string | null;
  allowComment: boolean;
  allowDuet: boolean;
  allowStitch: boolean;
  brandContent: boolean;
  brandOrganic: boolean;
  consent: boolean;
}

export interface ScheduleDraft {
  enabled: boolean;
  date: string;
  time: string;
  timeZone: string;
}

export interface ComposerInput {
  workspaceId: string | null;
  postType: PostTypeKey;
  accounts: SocialAccountDTO[];
  draft?: PostDTO | null;
  request: <T>(path: string, options?: { method?: string; body?: unknown }) => Promise<T>;
}

const REMEMBER_KEY = 'kinsopa.composer.accounts';

function readRemembered(): string[] {
  try {
    const raw = window.localStorage.getItem(REMEMBER_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

let counter = 0;
function localId(): string {
  counter += 1;
  return `m${Date.now().toString(36)}${counter}`;
}

export const EMPTY_TIKTOK: TikTokSettings = {
  privacyLevel: null,
  allowComment: false,
  allowDuet: false,
  allowStitch: false,
  brandContent: false,
  brandOrganic: false,
  consent: false,
};

/**
 * One hook owns the whole composer: chosen accounts, files, captions, scheduling
 * and the platform settings, plus the single source of truth for why a button is
 * disabled. Every rule comes from `@kinsopa/shared`, the same code the API uses.
 */
export function useComposer(input: ComposerInput) {
  const { workspaceId, postType, accounts, draft, request } = input;
  const shape = POST_TYPE_SHAPES[postType];

  const [selected, setSelected] = useState<string[]>(() => {
    if (draft) {
      return draft.variants
        .filter((variant) => !variant.isOriginal && variant.socialAccountId)
        .map((variant) => variant.socialAccountId as string);
    }
    const remembered = readRemembered();
    return accounts
      .filter(
        (account) =>
          supportsPostType(account.platform as PlatformKey, postType) &&
          account.status !== 'disconnected' &&
          (remembered.length === 0 || remembered.includes(account.id)),
      )
      .map((account) => account.id);
  });
  const [remember, setRemember] = useState(() => readRemembered().length > 0);

  const [caption, setCaption] = useState(draft?.body ?? '');
  const [perAccount, setPerAccount] = useState<Record<string, string>>(() => {
    const initial: Record<string, string> = {};
    if (!draft) return initial;
    for (const variant of draft.variants) {
      if (variant.isOriginal || !variant.socialAccountId) continue;
      if (variant.body !== draft.body) initial[variant.socialAccountId] = variant.body;
    }
    return initial;
  });

  const [media, setMedia] = useState<ComposerMediaItem[]>(() => {
    if (!draft) return [];
    const source =
      draft.variants.find((variant) => !variant.isOriginal && variant.media.length > 0) ??
      draft.variants.find((variant) => variant.media.length > 0);
    return (source?.media ?? []).map((item) => ({
      id: item.id || localId(),
      assetId: item.assetId ?? null,
      kind: item.kind,
      fileName: item.kind === 'video' ? 'Video' : 'Image',
      mimeType: item.mimeType,
      sizeBytes: item.sizeBytes,
      width: item.width ?? null,
      height: item.height ?? null,
      durationSec: item.durationSec ?? null,
      previewUrl: item.previewUrl ?? null,
      progress: 100,
      status: 'ready' as const,
      error: null,
      fit: item.fit ?? null,
    }));
  });

  const [tiktok, setTiktok] = useState<TikTokSettings>(() => {
    const stored = draft?.variants
      .map((variant) => variant.options?.tiktok as Partial<TikTokSettings> | undefined)
      .find(Boolean);
    return stored ? { ...EMPTY_TIKTOK, ...stored } : EMPTY_TIKTOK;
  });

  const [schedule, setSchedule] = useState<ScheduleDraft>(() => {
    const zone = draft?.timeZone ?? browserTimeZone();
    return {
      enabled: Boolean(draft?.scheduledAt),
      date: draft?.scheduledAt
        ? new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(new Date(draft.scheduledAt))
        : todayInZone(zone),
      time: draft?.scheduledAt
        ? new Intl.DateTimeFormat('en-GB', {
            timeZone: zone,
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
          }).format(new Date(draft.scheduledAt))
        : '09:00',
      timeZone: zone,
    };
  });

  const [uploading, setUploading] = useState(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const eligible = useMemo(
    () =>
      accounts.filter(
        (account) =>
          account.status !== 'disconnected' &&
          supportsPostType(account.platform as PlatformKey, postType),
      ),
    [accounts, postType],
  );

  const selectedAccounts = useMemo(
    () => eligible.filter((account) => selected.includes(account.id)),
    [eligible, selected],
  );

  const toggleAccount = useCallback((accountId: string) => {
    setSelected((current) =>
      current.includes(accountId)
        ? current.filter((id) => id !== accountId)
        : [...current, accountId],
    );
  }, []);

  const setAllAccounts = useCallback(
    (on: boolean) => setSelected(on ? eligible.map((account) => account.id) : []),
    [eligible],
  );

  useEffect(() => {
    if (!remember) {
      window.localStorage.removeItem(REMEMBER_KEY);
      return;
    }
    window.localStorage.setItem(REMEMBER_KEY, JSON.stringify(selected));
  }, [remember, selected]);

  /** Media rules for the chosen platforms, so the drop zone knows its limits. */
  const limits = useMemo(() => {
    const platforms = selectedAccounts.map((account) => account.platform as PlatformKey);
    const rules = platforms.map((platform) => mediaRuleFor(platform, postType));
    const images = rules.map((rule) => rule.image).filter(Boolean);
    const video = rules.map((rule) => rule.video).filter(Boolean);
    const maxImages = images.length > 0 ? Math.min(...images.map((rule) => rule!.max)) : 10;
    const maxBytes = Math.max(
      0,
      ...rules.flatMap((rule) => [rule.image?.maxBytesPerFile ?? 0, rule.video?.maxBytesPerFile ?? 0]),
    );
    const acceptsImage = shape.media === 'image' || shape.media === 'image-or-video';
    const acceptsVideo = shape.media === 'video' || shape.media === 'image-or-video';
    return {
      maxImages: Math.max(1, maxImages),
      maxBytes,
      acceptsImage,
      acceptsVideo,
      single: shape.media !== 'image',
    };
  }, [selectedAccounts, postType, shape.media]);

  const updateItem = useCallback((id: string, patch: Partial<ComposerMediaItem>) => {
    setMedia((current) => current.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  }, []);

  const runUpload = useCallback(
    async (id: string, file: File, kind: 'image' | 'video') => {
      if (!workspaceId) return;
      setUploading((count) => count + 1);
      try {
        const asset = await uploadFile({
          request,
          workspaceId,
          file,
          kind,
          onProgress: (percent) => updateItem(id, { progress: percent }),
        });
        updateItem(id, {
          assetId: asset.id,
          status: 'ready',
          progress: 100,
          error: null,
          previewUrl: asset.previewUrl,
          mimeType: asset.mimeType,
          sizeBytes: asset.sizeBytes,
          width: asset.width,
          height: asset.height,
          durationSec: asset.durationSec,
        });
      } catch (error) {
        updateItem(id, {
          status: 'failed',
          error: error instanceof Error ? error.message : 'That file could not be uploaded.',
        });
      } finally {
        setUploading((count) => Math.max(0, count - 1));
      }
    },
    [request, updateItem, workspaceId],
  );

  const addFiles = useCallback(
    (files: File[]) => {
      if (files.length === 0) return;
      const accepted: { item: ComposerMediaItem; file: File; kind: 'image' | 'video' }[] = [];

      for (const file of files) {
        const kind = kindForFile(file);
        if (!kind) continue;
        if (kind === 'image' && !limits.acceptsImage) continue;
        if (kind === 'video' && !limits.acceptsVideo) continue;
        accepted.push({
          kind,
          file,
          item: {
            id: localId(),
            assetId: null,
            kind,
            fileName: file.name || (kind === 'video' ? 'Video' : 'Image'),
            mimeType: file.type || '',
            sizeBytes: file.size,
            width: null,
            height: null,
            durationSec: null,
            previewUrl: null,
            progress: 0,
            status: 'uploading',
            error: null,
            fit: null,
            file,
          },
        });
      }
      if (accepted.length === 0) return;

      const kinds = new Set(accepted.map((entry) => entry.kind));
      setMedia((current) => {
        // A single-file type replaces what is there; a carousel appends.
        const keep = limits.single || kinds.size > 0 && kinds.has('video') ? [] : current;
        const room = limits.maxImages - keep.length;
        return [...keep, ...accepted.slice(0, Math.max(0, room)).map((entry) => entry.item)];
      });

      for (const entry of accepted) {
        void runUpload(entry.item.id, entry.file, entry.kind);
      }
    },
    [limits, runUpload],
  );

  const removeMedia = useCallback((id: string) => {
    setMedia((current) => current.filter((item) => item.id !== id));
  }, []);

  const replaceMedia = useCallback(
    (id: string, file: File) => {
      const kind = kindForFile(file);
      if (!kind) return;
      updateItem(id, {
        kind,
        fileName: file.name,
        mimeType: file.type,
        sizeBytes: file.size,
        previewUrl: null,
        progress: 0,
        status: 'uploading',
        error: null,
        assetId: null,
        file,
      });
      void runUpload(id, file, kind);
    },
    [runUpload, updateItem],
  );

  const retryMedia = useCallback(
    (id: string) => {
      const item = media.find((entry) => entry.id === id);
      if (!item?.file) return;
      updateItem(id, { status: 'uploading', progress: 0, error: null });
      void runUpload(id, item.file, item.kind);
    },
    [media, runUpload, updateItem],
  );

  const moveMedia = useCallback((id: string, direction: -1 | 1) => {
    setMedia((current) => {
      const index = current.findIndex((item) => item.id === id);
      const target = index + direction;
      if (index < 0 || target < 0 || target >= current.length) return current;
      const next = [...current];
      const [item] = next.splice(index, 1);
      next.splice(target, 0, item!);
      return next;
    });
  }, []);

  const setFit = useCallback(
    (id: string, fit: 'crop' | 'pad' | null) => updateItem(id, { fit }),
    [updateItem],
  );

  const mediaFacts: MediaFacts[] = media.map((item) => ({
    kind: item.kind,
    mimeType: item.mimeType,
    sizeBytes: item.sizeBytes,
    width: item.width,
    height: item.height,
    durationSec: item.durationSec,
    fit: item.fit,
  }));

  /** Every reason a target cannot go out, keyed by account. */
  const issues = useMemo(() => {
    const map = new Map<string, TargetIssue[]>();
    for (const account of selectedAccounts) {
      const platform = account.platform as PlatformKey;
      const accountIssues = checkTarget({
        platform,
        postType,
        caption: perAccount[account.id] ?? caption,
        media: mediaFacts,
      });
      if (account.status === 'reconnect_needed') {
        accountIssues.unshift({
          field: 'platform',
          message: 'needs to be reconnected before it can publish.',
        });
      }
      if (platform === 'tiktok' && postType !== 'story') {
        if (!tiktok.privacyLevel) {
          accountIssues.unshift({ field: 'platform', message: 'needs a privacy setting chosen.' });
        }
        if (!tiktok.consent) {
          accountIssues.unshift({ field: 'platform', message: 'needs the TikTok consent box ticked.' });
        }
      }
      map.set(account.id, accountIssues);
    }
    return map;
  }, [selectedAccounts, postType, perAccount, caption, mediaFacts, tiktok]);

  const scheduledInstant = useMemo(() => {
    if (!schedule.enabled) return null;
    return zonedDateTimeToInstant(schedule.date, schedule.time, schedule.timeZone);
  }, [schedule]);

  /**
   * The one sentence that explains a disabled button. Ordered by what the user
   * has to do first, and always naming the platform for a platform-specific block.
   */
  const blockReason = useMemo(() => {
    if (eligible.length === 0) {
      return `No connected account can publish a ${postType} yet.`;
    }
    if (selectedAccounts.length === 0) return 'Select an account.';
    if (media.some((item) => item.status === 'uploading')) return 'Wait for the upload to finish.';
    if (media.some((item) => item.status === 'failed')) return 'A file failed to upload — retry it.';
    if (shape.media !== 'none' && media.length === 0) {
      return shape.media === 'video' ? 'Add a video.' : 'Add an image.';
    }
    if (shape.hasCaption && caption.trim().length === 0) return 'Write a caption.';
    if (schedule.enabled) {
      if (!scheduledInstant) return 'Pick a date and time.';
      if (scheduledInstant.getTime() < Date.now() + 60_000) {
        return 'Pick a time at least a minute from now.';
      }
    }
    for (const account of selectedAccounts) {
      const list = issues.get(account.id) ?? [];
      if (list.length > 0) {
        const label = PLATFORM_CAPABILITIES[account.platform as PlatformKey]?.shortLabel ?? 'This account';
        return `${label}: ${list[0]!.message}`;
      }
    }
    return null;
  }, [
    eligible.length,
    selectedAccounts,
    media,
    shape,
    caption,
    schedule.enabled,
    scheduledInstant,
    issues,
    postType,
  ]);

  const payload = useCallback((): PublishPostPayload => {
    const options = (account: SocialAccountDTO) =>
      account.platform === 'tiktok'
        ? {
            tiktok: {
              privacyLevel: tiktok.privacyLevel,
              disableComment: !tiktok.allowComment,
              disableDuet: !tiktok.allowDuet,
              disableStitch: !tiktok.allowStitch,
              brandContentToggle: tiktok.brandContent,
              brandOrganicToggle: tiktok.brandOrganic,
              consent: tiktok.consent,
            },
          }
        : {};

    return {
      postType,
      body: caption,
      hashtags: [],
      targets: selectedAccounts.map((account) => ({
        socialAccountId: account.id,
        body: perAccount[account.id] ?? caption,
        hashtags: [],
        media: media
          .filter((item) => item.status === 'ready' && item.assetId)
          .map((item) => ({ assetId: item.assetId as string, fit: item.fit })),
        options: options(account),
      })),
      scheduledAt: schedule.enabled ? (scheduledInstant?.toISOString() ?? null) : null,
      ...(schedule.enabled ? { timeZone: schedule.timeZone } : {}),
    };
  }, [postType, caption, selectedAccounts, perAccount, media, schedule, scheduledInstant, tiktok]);

  return {
    shape,
    caption,
    setCaption,
    perAccount,
    setPerAccountCaption: (accountId: string, value: string | null) =>
      setPerAccount((current) => {
        const next = { ...current };
        if (value === null) delete next[accountId];
        else next[accountId] = value;
        return next;
      }),
    captionLimitFor: (platform: PlatformKey) => captionLimitFor(platform, postType),
    eligible,
    selected,
    selectedAccounts,
    toggleAccount,
    setAllAccounts,
    remember,
    setRemember,
    media,
    limits,
    uploading,
    addFiles,
    removeMedia,
    replaceMedia,
    retryMedia,
    moveMedia,
    setFit,
    tiktok,
    setTiktok,
    schedule,
    setSchedule,
    scheduledInstant,
    issues,
    blockReason,
    payload,
  };
}

export type Composer = ReturnType<typeof useComposer>;
