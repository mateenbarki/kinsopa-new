/**
 * The one capability config for post types.
 *
 * Everything that decides "can this go there?" lives here: which platforms accept
 * a kind of post, the media rule that applies, the caption limit, and the render
 * profile the media pipeline targets. The composer, the client-side checks and
 * the API validation all call these functions, so a rule can never disagree with
 * itself between the browser and the server.
 *
 * Platform facts (sizes, ratios, durations, scopes) stay in `platforms.ts`; this
 * file only decides which of those facts applies to a post type.
 */

import {
  PLATFORM_CAPABILITIES,
  PLATFORM_DISPLAY_ORDER,
  type MediaRule,
  type PlatformKey,
} from './platforms.js';

export const POST_TYPE_KEYS = ['text', 'image', 'video', 'story'] as const;
export type PostTypeKey = (typeof POST_TYPE_KEYS)[number];

export const POST_TYPE_LABELS: Record<PostTypeKey, string> = {
  text: 'Text post',
  image: 'Image post',
  video: 'Video post',
  story: 'Story',
};

/** How the composer treats a type before any platform is chosen. */
export interface PostTypeShape {
  key: PostTypeKey;
  /** Media the type requires: none, images, one video, or either. */
  media: 'none' | 'image' | 'video' | 'image-or-video';
  /** Stories are the only type without a caption. */
  hasCaption: boolean;
  /** True when the preview is a vertical 9:16 frame. */
  vertical: boolean;
}

export const POST_TYPE_SHAPES: Record<PostTypeKey, PostTypeShape> = {
  text: { key: 'text', media: 'none', hasCaption: true, vertical: false },
  image: { key: 'image', media: 'image', hasCaption: true, vertical: false },
  video: { key: 'video', media: 'video', hasCaption: true, vertical: false },
  story: { key: 'story', media: 'image-or-video', hasCaption: false, vertical: true },
};

export function isPostTypeKey(value: unknown): value is PostTypeKey {
  return typeof value === 'string' && (POST_TYPE_KEYS as readonly string[]).includes(value);
}

export function supportsPostType(platform: PlatformKey, type: PostTypeKey): boolean {
  return PLATFORM_CAPABILITIES[platform].postTypes[type] === true;
}

/** Platforms that accept a kind of post, in the product's display order. */
export function platformsForPostType(type: PostTypeKey): PlatformKey[] {
  return PLATFORM_DISPLAY_ORDER.filter((platform) => supportsPostType(platform, type));
}

/**
 * The media rule that applies to one platform and post type. `null` when the
 * platform takes no media for that type.
 */
export function mediaRuleFor(
  platform: PlatformKey,
  type: PostTypeKey,
): { image: MediaRule | null; video: MediaRule | null } {
  const caps = PLATFORM_CAPABILITIES[platform];
  if (type === 'text') return { image: null, video: null };
  if (type === 'story') {
    return { image: caps.story?.image ?? null, video: caps.story?.video ?? null };
  }
  return { image: caps.media.images, video: caps.media.video };
}

/**
 * Caption limit for a platform and post type. TikTok photo posts are titled
 * rather than captioned, so they take the much shorter title limit; stories have
 * no caption at all.
 */
export function captionLimitFor(platform: PlatformKey, type: PostTypeKey): number {
  if (type === 'story') return 0;
  if (platform === 'tiktok' && type === 'image') return 90;
  return PLATFORM_CAPABILITIES[platform].text.maxChars;
}

export function hashtagLimitFor(platform: PlatformKey): number {
  return PLATFORM_CAPABILITIES[platform].text.maxHashtags;
}

/** Facts about one uploaded file, read server-side by the media pipeline. */
export interface MediaFacts {
  kind: 'image' | 'video';
  mimeType: string;
  sizeBytes: number;
  width?: number | null;
  height?: number | null;
  durationSec?: number | null;
  /** A decision the user already made for this platform: crop or pad to fit. */
  fit?: 'crop' | 'pad' | null;
}

export interface TargetCheckInput {
  platform: PlatformKey;
  postType: PostTypeKey;
  caption: string;
  media: MediaFacts[];
}

export interface TargetIssue {
  /** Which part of the target is wrong; the composer highlights it. */
  field: 'platform' | 'postType' | 'caption' | 'media';
  /** Message without the platform name — the caller prefixes it. */
  message: string;
}

const MB = 1024 * 1024;

function formatBytes(bytes: number): string {
  if (bytes >= MB) {
    const value = bytes / MB;
    return `${Number.isInteger(value) ? value : value.toFixed(1)} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function formatDuration(seconds: number): string {
  const whole = Math.round(seconds);
  if (whole < 60) return `${whole} s`;
  const minutes = Math.floor(whole / 60);
  const rest = whole % 60;
  return rest === 0 ? `${minutes} min` : `${minutes} min ${rest} s`;
}

function ratioOf(facts: MediaFacts): number | null {
  if (!facts.width || !facts.height) return null;
  return facts.width / facts.height;
}

function mimeAllowed(facts: MediaFacts, rule: MediaRule): boolean {
  const accepted = [...(rule.accepts ?? []), ...rule.mimeTypes];
  return accepted.some((pattern) =>
    pattern.endsWith('/*')
      ? facts.mimeType.startsWith(pattern.slice(0, -1))
      : facts.mimeType === pattern,
  );
}

function ruleForKind(
  rule: { image: MediaRule | null; video: MediaRule | null },
  kind: 'image' | 'video',
): MediaRule | null {
  return kind === 'image' ? rule.image : rule.video;
}

/**
 * Every reason one target cannot be published, in the order the composer shows
 * them. Empty means the target is publishable.
 *
 * The messages never crop or trim silently: an out-of-range ratio or length is
 * reported so the user can choose to crop, pad or drop the platform.
 */
export function checkTarget(input: TargetCheckInput): TargetIssue[] {
  const issues: TargetIssue[] = [];
  const caps = PLATFORM_CAPABILITIES[input.platform];
  const shape = POST_TYPE_SHAPES[input.postType];

  if (!supportsPostType(input.platform, input.postType)) {
    issues.push({
      field: 'platform',
      message:
        input.postType === 'text'
          ? 'does not accept text-only posts.'
          : input.postType === 'story'
            ? 'does not publish stories through Kinsopa.'
            : `does not accept ${shape.key} posts.`,
    });
    return issues;
  }

  const captionLimit = captionLimitFor(input.platform, input.postType);
  if (shape.hasCaption && captionLimit > 0 && input.caption.length > captionLimit) {
    issues.push({
      field: 'caption',
      message: `caption is ${input.caption.length.toLocaleString('en-US')} characters; the limit is ${captionLimit.toLocaleString('en-US')}.`,
    });
  }

  const rules = mediaRuleFor(input.platform, input.postType);
  const media = input.media;

  if (shape.media === 'none') {
    if (media.length > 0) {
      issues.push({ field: 'media', message: 'takes text only — remove the media.' });
    } else if (input.caption.trim().length === 0) {
      issues.push({ field: 'caption', message: 'needs some text.' });
    }
    return issues;
  }

  if (media.length === 0) {
    issues.push({
      field: 'media',
      message: shape.media === 'video' ? 'needs a video.' : 'needs an image.',
    });
    return issues;
  }

  // A type carries one kind of media only: images and video never mix.
  const kinds = new Set(media.map((item) => item.kind));
  if (kinds.size > 1) {
    issues.push({ field: 'media', message: 'takes either images or a video, not both.' });
    return issues;
  }
  const kind = media[0]!.kind;

  if (shape.media === 'image' && kind !== 'image') {
    issues.push({ field: 'media', message: 'takes images, not video.' });
    return issues;
  }
  if (shape.media === 'video' && kind !== 'video') {
    issues.push({ field: 'media', message: 'takes a video, not images.' });
    return issues;
  }

  const rule = ruleForKind(rules, kind);
  if (!rule) {
    issues.push({
      field: 'media',
      message: kind === 'video' ? 'does not accept video here.' : 'does not accept images here.',
    });
    return issues;
  }

  if (media.length < rule.min) {
    issues.push({
      field: 'media',
      message: rule.min === 1 ? 'needs one file.' : `needs at least ${rule.min} files.`,
    });
  }
  if (media.length > rule.max) {
    issues.push({
      field: 'media',
      message:
        rule.max === 1
          ? `takes exactly one file — you added ${media.length}.`
          : `takes up to ${rule.max} files — you added ${media.length}.`,
    });
  }
  if (media.length > 1 && !caps.carousel) {
    issues.push({ field: 'media', message: 'takes one image per post.' });
  }

  media.forEach((item, index) => {
    const label = media.length > 1 ? `File ${index + 1}` : 'This file';
    if (item.kind !== kind) {
      issues.push({ field: 'media', message: `${label.toLowerCase()} is the wrong kind of file.` });
      return;
    }
    if (!mimeAllowed(item, rule)) {
      issues.push({
        field: 'media',
        message: `${label.toLowerCase()} is ${item.mimeType || 'an unknown format'}; ${caps.label} accepts ${rule.mimeTypes.join(', ')}.`,
      });
      return;
    }
    if (item.sizeBytes > rule.maxBytesPerFile) {
      issues.push({
        field: 'media',
        message: `${label.toLowerCase()} is ${formatBytes(item.sizeBytes)}; the limit is ${formatBytes(rule.maxBytesPerFile)}.`,
      });
    }
    if (rule.aspect) {
      const ratio = ratioOf(item);
      const fits = ratio !== null && ratio >= rule.aspect.min - 0.005 && ratio <= rule.aspect.max + 0.005;
      if (!fits && !item.fit) {
        issues.push({
          field: 'media',
          message: `${label.toLowerCase()} is ${ratio ? formatRatio(ratio) : 'an unknown ratio'}; ${caps.label} accepts ${formatRatio(rule.aspect.min, true)} to ${formatRatio(rule.aspect.max, true)}. Crop or pad it to fit.`,
        });
      }
    }
    if (kind === 'video') {
      // Vertical video on a platform with separate Reel rules is judged as a Reel.
      const reel = caps.reel;
      const ratio = ratioOf(item);
      const isVertical = ratio !== null && Math.abs(ratio - 9 / 16) <= 0.06;
      const durationRule = isVertical && reel ? reel.durationSec : rule.durationSec;
      if (durationRule && item.durationSec != null) {
        if (item.durationSec < durationRule.min) {
          issues.push({
            field: 'media',
            message: `${label.toLowerCase()} is ${formatDuration(item.durationSec)}; ${caps.label} needs at least ${formatDuration(durationRule.min)}.`,
          });
        } else if (item.durationSec > durationRule.max) {
          issues.push({
            field: 'media',
            message: `${label.toLowerCase()} is ${formatDuration(item.durationSec)}; the limit is ${formatDuration(durationRule.max)}.`,
          });
        }
      }
      if (isVertical && reel && item.width && item.height) {
        if (item.width < reel.minWidth || item.height < reel.minHeight) {
          issues.push({
            field: 'media',
            message: `${label.toLowerCase()} is ${item.width}×${item.height}; ${caps.label} needs at least ${reel.minWidth}×${reel.minHeight}.`,
          });
        }
      }
      if (isVertical && reel && !item.fit && rule.aspect) {
        const fits = ratio !== null && ratio >= rule.aspect.min - 0.005 && ratio <= rule.aspect.max + 0.005;
        if (!fits) {
          issues.push({
            field: 'media',
            message: `${label.toLowerCase()} is not 9:16; crop or pad it for ${caps.label}.`,
          });
        }
      }
    }
  });

  return issues;
}

export function formatRatio(ratio: number, approx = false): string {
  const known: [number, string][] = [
    [1, '1:1'],
    [4 / 5, '4:5'],
    [9 / 16, '9:16'],
    [16 / 9, '16:9'],
    [4 / 3, '4:3'],
    [3 / 4, '3:4'],
    [1.91, '1.91:1'],
    [2 / 3, '2:3'],
    [1.5, '3:2'],
  ];
  for (const [value, label] of known) {
    if (Math.abs(ratio - value) < 0.02) return label;
  }
  return `${ratio.toFixed(2)}:1${approx ? '' : ''}`;
}

/** True when the platform can take this many images as one post. */
export function carouselLimit(platform: PlatformKey, type: PostTypeKey): number {
  return mediaRuleFor(platform, type).image?.max ?? 1;
}

/**
 * What the media pipeline renders for one platform and post type. The worker
 * converts to `mime`, bounds the long edge and, when the user chose a fit,
 * crops or pads to the platform's own ratio.
 */
export interface RenderProfile {
  mime: 'image/jpeg' | 'video/mp4';
  /** Longest edge, in pixels. */
  maxEdge: number;
  /** Ratio to produce when the user asked for a crop or a pad. */
  targetRatio: number | null;
  /** True when the output keeps the platform's own ratio bounds. */
  padToRatio: boolean;
}

export function renderProfileFor(
  platform: PlatformKey,
  type: PostTypeKey,
  kind: 'image' | 'video',
  fit: 'crop' | 'pad' | null | undefined,
): RenderProfile {
  const caps = PLATFORM_CAPABILITIES[platform];
  const story = type === 'story';
  const targetRatio = story ? 9 / 16 : fit === 'pad' || fit === 'crop' ? 4 / 5 : null;
  return {
    mime: kind === 'image' ? 'image/jpeg' : 'video/mp4',
    maxEdge: story ? 1920 : 1440,
    targetRatio,
    padToRatio: Boolean(fit),
  };
}
