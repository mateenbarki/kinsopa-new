import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  PLATFORM_CAPABILITIES,
  POST_TYPE_SHAPES,
  TIKTOK_DISCLOSURE_VERSION,
  checkTarget,
  captionLimitFor,
  mediaRuleFor,
  planMedia,
  planPublish,
  supportsPostType,
  type LocalMediaNote,
  type MediaFacts,
  type PlatformKey,
  type PostDTO,
  type PostTypeKey,
  type SocialAccountDTO,
  type TargetIssue,
} from '@kinsopa/shared';
import type { PublishPostPayload } from '../../lib/queries';
import { inspectFile, kindForFile } from '../../lib/media/files';
import { isHeic } from '../../lib/media/worker/drawImage';
import { loadLocalDraft, type LocalDraftItem } from '../../lib/media/localDrafts';
import { describeOutput, type MediaChoice, type PublishMedia } from '../../lib/publishing/run';
import { browserTimeZone, todayInZone, zonedDateTimeToInstant } from '../../lib/schedule';

/**
 * One file of the post. A file the user just picked lives in `file`, on this device,
 * until the post is sent; one that was uploaded with an earlier version of the post
 * is referred to by `assetId`.
 */
export interface ComposerMediaItem {
  id: string;
  kind: 'image' | 'video';
  fileName: string;
  facts: MediaFacts;
  /** An object URL for a local file, a signed link for a stored one. */
  previewUrl: string | null;
  status: 'reading' | 'ready' | 'failed';
  error: string | null;
  fit: 'crop' | 'pad' | null;
  file: File | null;
  assetId: string | null;
  /** A stored post can hold a different version of the file for each account. */
  versions: Record<string, MediaChoice>;
}

export interface TikTokSettings {
  /** Null until the user picks one: TikTok requires an explicit choice. */
  privacyLevel: string | null;
  allowComment: boolean;
  allowDuet: boolean;
  allowStitch: boolean;
  /** A paid partnership: TikTok's `brand_content_toggle`. */
  brandContent: boolean;
  /** The user's own brand is being promoted: TikTok's `brand_organic_toggle`. */
  brandOrganic: boolean;
  consent: boolean;
  /**
   * A saved post whose disclosure was stored with the old, swapped mapping. Its two
   * boxes are shown unchecked, because nobody can tell which one the user meant.
   */
  disclosureNeedsReview: boolean;
}

export interface ScheduleDraft {
  enabled: boolean;
  date: string;
  time: string;
  timeZone: string;
}

export interface ComposerInput {
  postType: PostTypeKey;
  accounts: SocialAccountDTO[];
  draft?: PostDTO | null;
  /** The server's upload limit, once it is known. */
  uploadLimitBytes: number | null;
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

/** The files a saved post already has in storage, in order. */
function storedMedia(draft: PostDTO): ComposerMediaItem[] {
  const targets = draft.variants.filter((variant) => !variant.isOriginal && variant.media.length > 0);
  const source = targets[0] ?? draft.variants.find((variant) => variant.media.length > 0);
  return (source?.media ?? []).map((item, index) => ({
    id: localId(),
    kind: item.kind,
    fileName: item.kind === 'video' ? 'Video' : 'Image',
    facts: {
      kind: item.kind,
      mimeType: item.mimeType,
      sizeBytes: item.sizeBytes,
      width: item.width,
      height: item.height,
      durationSec: item.durationSec,
    },
    previewUrl: item.previewUrl ?? null,
    status: 'ready',
    error: null,
    fit: item.fit ?? null,
    file: null,
    assetId: item.assetId,
    versions: Object.fromEntries(
      targets.flatMap((target) => {
        const version = target.media[index];
        return version?.assetId && target.socialAccountId
          ? [[target.socialAccountId, { assetId: version.assetId, fit: version.fit ?? null }]]
          : [];
      }),
    ),
  }));
}

function localItem(
  file: File,
  kind: 'image' | 'video',
  known?: Pick<ComposerMediaItem, 'facts' | 'fit' | 'fileName'>,
): ComposerMediaItem {
  return {
    id: localId(),
    kind,
    fileName: known?.fileName ?? (file.name || (kind === 'video' ? 'Video' : 'Image')),
    facts: known?.facts ?? { kind, mimeType: file.type, sizeBytes: file.size },
    previewUrl: URL.createObjectURL(file),
    status: known ? 'ready' : 'reading',
    error: null,
    fit: known?.fit ?? null,
    file,
    assetId: null,
    versions: {},
  };
}

export const EMPTY_TIKTOK: TikTokSettings = {
  privacyLevel: null,
  allowComment: false,
  allowDuet: false,
  allowStitch: false,
  brandContent: false,
  brandOrganic: false,
  consent: false,
  disclosureNeedsReview: false,
};

/**
 * One hook owns the whole composer: chosen accounts, files, captions, scheduling
 * and the platform settings, plus the single source of truth for why a button is
 * disabled. Every rule comes from `@kinsopa/shared`, the same code the API uses.
 */
export function useComposer(input: ComposerInput) {
  const { postType, accounts, draft, uploadLimitBytes } = input;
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

  const [media, setMedia] = useState<ComposerMediaItem[]>(() => (draft ? storedMedia(draft) : []));
  /** Files of this draft that are only on the device where it was saved. */
  const [missingFiles, setMissingFiles] = useState<LocalMediaNote[]>([]);

  // Previews of local files hold on to their file until they are released.
  const previews = useRef(new Set<string>());
  useEffect(() => {
    const shown = new Set(media.flatMap((item) => (item.file && item.previewUrl ? [item.previewUrl] : [])));
    for (const url of previews.current) if (!shown.has(url)) URL.revokeObjectURL(url);
    previews.current = shown;
  }, [media]);
  useEffect(
    () => () => {
      for (const url of previews.current) URL.revokeObjectURL(url);
    },
    [],
  );

  const updateItem = useCallback((id: string, patch: Partial<ComposerMediaItem>) => {
    setMedia((current) => current.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  }, []);

  /** Reads what the file is. Nothing is sent anywhere. */
  const inspect = useCallback(
    async (id: string, file: File, kind: 'image' | 'video') => {
      try {
        const facts = await inspectFile(file, kind, (preview) =>
          updateItem(id, { previewUrl: URL.createObjectURL(preview) }),
        );
        updateItem(id, { facts, status: 'ready', error: null });
      } catch (error) {
        updateItem(id, {
          status: 'failed',
          error: error instanceof Error ? error.message : 'This file could not be read.',
        });
      }
    },
    [updateItem],
  );

  const draftId = draft?.id ?? null;
  const expectsLocalFiles = (draft?.localMedia.length ?? 0) > 0;
  useEffect(() => {
    if (!draftId || !expectsLocalFiles) return;
    let current = true;
    void loadLocalDraft(draftId).then((items) => {
      if (!current) return;
      if (!items) {
        setMissingFiles(draft?.localMedia ?? []);
        return;
      }
      const local = new Map(
        items.flatMap((item) =>
          item.type === 'local' ? [[item, localItem(item.file, item.kind, item)] as const] : [],
        ),
      );
      setMedia((stored) =>
        items.flatMap((item) => {
          if (item.type === 'local') return [local.get(item)!];
          return stored.filter((entry) => entry.assetId === item.assetId);
        }),
      );
      // The browser may need help to show these, as it did when they were added.
      for (const item of local.values()) {
        if (isHeic(item.facts.mimeType)) void inspect(item.id, item.file!, item.kind);
      }
    });
    return () => {
      current = false;
    };
    // The draft is read once, when it opens: later refetches must not undo edits.
  }, [draftId, expectsLocalFiles, inspect]);

  const [tiktok, setTiktok] = useState<TikTokSettings>(() => {
    const stored = draft?.variants
      .map((variant) => variant.options?.tiktok as Partial<TikTokSettings> | undefined)
      .find(Boolean);
    if (!stored) return EMPTY_TIKTOK;
    // Saved under TikTok's own names, which say what is switched off.
    const saved = stored as Partial<Record<string, unknown>>;
    // Before version 2 the two commercial-content boxes were stored the other way
    // round, so those values mean the opposite of what they say: they are dropped and
    // the user is asked to tick them again rather than publish a wrong disclosure.
    const current = saved.commercialDisclosureVersion === TIKTOK_DISCLOSURE_VERSION;
    const wasTicked = saved.brandContentToggle === true || saved.brandOrganicToggle === true;
    return {
      privacyLevel: typeof saved.privacyLevel === 'string' ? saved.privacyLevel : null,
      allowComment: saved.disableComment === false,
      allowDuet: saved.disableDuet === false,
      allowStitch: saved.disableStitch === false,
      brandContent: current && saved.brandContentToggle === true,
      brandOrganic: current && saved.brandOrganicToggle === true,
      consent: saved.consent === true,
      disclosureNeedsReview: !current && wasTicked,
    };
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

  const addFiles = useCallback(
    (files: File[]) => {
      const accepted: ComposerMediaItem[] = [];
      for (const file of files) {
        const kind = kindForFile(file);
        if (kind === 'image' ? limits.acceptsImage : kind === 'video' && limits.acceptsVideo) {
          accepted.push(localItem(file, kind!));
        }
      }
      if (accepted.length === 0) return;

      // A single-file type replaces what is there; a carousel appends.
      const replaces = limits.single || accepted.some((item) => item.kind === 'video');
      const room = limits.maxImages - (replaces ? 0 : media.length);
      const added = accepted.slice(0, Math.max(0, room));
      for (const item of accepted.slice(added.length)) URL.revokeObjectURL(item.previewUrl!);

      setMedia((current) => [...(replaces ? [] : current), ...added]);
      setMissingFiles([]);
      for (const item of added) void inspect(item.id, item.file!, item.kind);
    },
    [limits, inspect, media.length],
  );

  const removeMedia = useCallback((id: string) => {
    setMedia((current) => current.filter((item) => item.id !== id));
  }, []);

  const replaceMedia = useCallback(
    (id: string, file: File) => {
      const kind = kindForFile(file);
      if (!kind) return;
      const { id: _id, ...replacement } = localItem(file, kind);
      updateItem(id, replacement);
      void inspect(id, file, kind);
    },
    [inspect, updateItem],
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
    // A new choice starts from the file itself, not from a version made for an old one.
    (id: string, fit: 'crop' | 'pad' | null) => updateItem(id, { fit, versions: {} }),
    [updateItem],
  );

  /** What will be made of each local file when the post is sent, by item. */
  const conversions = useMemo(() => {
    const local = media.filter((item) => item.file && item.status === 'ready');
    const plan = planPublish({
      media: local.map((item) => ({ ...item.facts, fit: item.fit })),
      destinations: selectedAccounts.map((account) => ({
        id: account.id,
        platform: account.platform as PlatformKey,
      })),
      postType,
      uploadLimitBytes,
    });
    const notes = new Map<string, string[]>();
    for (const output of plan.outputs) {
      if (!output.profile) continue;
      const { id } = local[output.sourceIndex]!;
      notes.set(id, [...(notes.get(id) ?? []), describeOutput(output)]);
    }
    return notes;
  }, [media, selectedAccounts, postType, uploadLimitBytes]);

  /** Every reason a target cannot go out, keyed by account. */
  const issues = useMemo(() => {
    const map = new Map<string, TargetIssue[]>();
    for (const account of selectedAccounts) {
      const platform = account.platform as PlatformKey;
      const accountIssues = checkTarget({
        platform,
        postType,
        caption: perAccount[account.id] ?? caption,
        // Judged as what the platform will receive: a file that is converted before it
        // is sent only has to be right afterwards.
        media: media.map(
          (item) =>
            planMedia({
              facts: { ...item.facts, fit: item.fit },
              platform,
              postType,
              uploadLimitBytes,
            }).output,
        ),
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
  }, [selectedAccounts, postType, perAccount, caption, media, tiktok, uploadLimitBytes]);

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
    if (media.some((item) => item.status === 'reading')) return 'Reading your files…';
    if (media.some((item) => item.status === 'failed')) {
      return 'A file could not be read. Replace or remove it.';
    }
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

  const payload = useCallback((files: Record<string, MediaChoice[]>): PublishPostPayload => {
    const options = (account: SocialAccountDTO) =>
      account.platform === 'tiktok'
        ? {
            tiktok: {
              privacyLevel: tiktok.privacyLevel,
              disableComment: !tiktok.allowComment,
              disableDuet: !tiktok.allowDuet,
              disableStitch: !tiktok.allowStitch,
              // Named after TikTok's own fields: brand_content_toggle is a paid
              // partnership, brand_organic_toggle is the user's own brand.
              brandContentToggle: tiktok.brandContent,
              brandOrganicToggle: tiktok.brandOrganic,
              commercialDisclosureVersion: TIKTOK_DISCLOSURE_VERSION,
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
        media: files[account.id] ?? [],
        options: options(account),
      })),
      scheduledAt: schedule.enabled ? (scheduledInstant?.toISOString() ?? null) : null,
      ...(schedule.enabled ? { timeZone: schedule.timeZone } : {}),
    };
  }, [postType, caption, selectedAccounts, perAccount, schedule, scheduledInstant, tiktok]);

  const choiceFor = (item: ComposerMediaItem, accountId: string): MediaChoice =>
    item.versions[accountId] ?? { assetId: item.assetId!, fit: item.fit };

  /** Everything a publish needs, including the files that are still on this device. */
  const publishInput = () => ({
    postType,
    accounts: selectedAccounts.map((account) => ({
      id: account.id,
      platform: account.platform as PlatformKey,
    })),
    media: media.map(
      (item): PublishMedia => ({
        fileName: item.fileName,
        kind: item.kind,
        fit: item.fit,
        ...(item.file
          ? { source: 'local', file: item.file, facts: item.facts }
          : { source: 'asset', choiceFor: (accountId) => choiceFor(item, accountId) }),
      }),
    ),
    scheduled: schedule.enabled,
    then: { kind: 'publish' as const, payload },
  });

  /**
   * The draft as the server stores it, and the files that stay here. Saving a draft
   * never uploads: the server only learns their names.
   */
  const draftInput = (): { payload: PublishPostPayload; files: LocalDraftItem[] } => {
    const stored = media.filter((item) => item.assetId);
    return {
      payload: {
        ...payload(
          Object.fromEntries(
            selectedAccounts.map((account) => [
              account.id,
              stored.map((item) => choiceFor(item, account.id)),
            ]),
          ),
        ),
        localMedia: media
          .filter((item) => item.file && item.status === 'ready')
          .map((item) => ({ fileName: item.fileName.slice(0, 255), kind: item.kind })),
      },
      files: media.flatMap((item): LocalDraftItem[] => {
        if (item.assetId) return [{ type: 'asset', assetId: item.assetId }];
        if (!item.file || item.status !== 'ready') return [];
        const { kind, fileName, fit, facts, file } = item;
        return [{ type: 'local', kind, fileName, fit, facts, file }];
      }),
    };
  };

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
    missingFiles,
    conversions,
    limits,
    addFiles,
    removeMedia,
    replaceMedia,
    moveMedia,
    setFit,
    tiktok,
    setTiktok,
    schedule,
    setSchedule,
    scheduledInstant,
    issues,
    blockReason,
    publishInput,
    draftInput,
  };
}

export type Composer = ReturnType<typeof useComposer>;
