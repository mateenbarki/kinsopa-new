import { z } from 'zod';
import { PLATFORM_CAPABILITIES, PLATFORM_KEYS, type PlatformKey } from './platforms.js';

export const roleSchema = z.enum(['owner', 'admin', 'editor', 'viewer']);

export const platformSchema = z.enum([
  'facebook',
  'instagram',
  'threads',
  'linkedin',
  'youtube',
  'tiktok',
  'x',
  'pinterest',
]);

export const socialAccountStatusSchema = z.enum([
  'connected',
  'expiring',
  'reconnect_needed',
  'permission_missing',
  'disconnected',
]);

export const variantStatusSchema = z.enum([
  'draft',
  'queued',
  'publishing',
  'processing',
  'published',
  'failed',
  'needs_review',
]);

export const postStatusSchema = z.enum([
  'draft',
  'queued',
  'publishing',
  'processing',
  'published',
  'partially_published',
  'failed',
  'needs_review',
]);

export const uuidSchema = z.uuid();

export const workspaceNameSchema = z
  .string()
  .trim()
  .min(2, 'Use at least 2 characters.')
  .max(60, 'Use 60 characters or fewer.');

export const createWorkspaceSchema = z.object({
  name: workspaceNameSchema,
});

export const updateWorkspaceSchema = z.object({
  name: workspaceNameSchema,
});

export const inviteMemberSchema = z.object({
  email: z.email('Enter a valid email address.').max(320),
  role: z.enum(['admin', 'editor', 'viewer']),
});

export const updateMemberRoleSchema = z.object({
  role: z.enum(['admin', 'editor', 'viewer']),
});

export const mediaItemSchema = z.object({
  /** Client-side identifier. */
  id: z.string().min(1).max(120),
  /** The stored asset this item points at. Files live in the media store. */
  assetId: uuidSchema.optional(),
  kind: z.enum(['image', 'video']),
  mimeType: z.string().min(1).max(120),
  sizeBytes: z.number().int().nonnegative(),
  width: z.number().int().positive().nullable().optional(),
  height: z.number().int().positive().nullable().optional(),
  durationSec: z.number().nonnegative().nullable().optional(),
  altText: z.string().max(1000).optional(),
  /** The user's decision when the file's ratio does not fit the platform. */
  fit: z.enum(['crop', 'pad']).nullable().optional(),
});

export type MediaItem = z.infer<typeof mediaItemSchema>;

export const variantInputSchema = z.object({
  /** Null on the Original variant; a social account id on a per-account variant. */
  socialAccountId: uuidSchema.nullable().optional(),
  isOriginal: z.boolean().default(false),
  body: z.string().max(63206).default(''),
  hashtags: z.array(z.string().max(120)).max(30).default([]),
  linkUrl: z.string().max(2048).nullable().optional(),
  altText: z.string().max(1000).nullable().optional(),
  media: z.array(mediaItemSchema).max(35).default([]),
  options: z.record(z.string(), z.unknown()).default({}),
});

export type VariantInput = z.infer<typeof variantInputSchema>;

/** What the user picked on the create page; it decides which platforms apply. */
export const postTypeSchema = z.enum(['text', 'image', 'video', 'story']);

export type PostType = z.infer<typeof postTypeSchema>;

/** A date the browser sends as ISO 8601; anything unparseable is rejected. */
const isoDateTime = z
  .string()
  .trim()
  .refine((value) => !Number.isNaN(Date.parse(value)), 'Enter a valid date and time.');

/** One account's part of a post: what actually gets published there. */
export const publishTargetSchema = z.object({
  socialAccountId: uuidSchema,
  body: z.string().max(63206).default(''),
  hashtags: z.array(z.string().max(120)).max(30).default([]),
  media: z
    .array(
      z.object({
        assetId: uuidSchema,
        fit: z.enum(['crop', 'pad']).nullable().default(null),
      }),
    )
    .max(35)
    .default([]),
  options: z.record(z.string(), z.unknown()).default({}),
});

export type PublishTargetInput = z.infer<typeof publishTargetSchema>;

export const publishPostSchema = z.object({
  postType: postTypeSchema,
  body: z.string().max(63206).default(''),
  hashtags: z.array(z.string().max(120)).max(30).default([]),
  targets: z.array(publishTargetSchema).min(1, 'Pick at least one account.'),
  /** Absent or null publishes now; a date schedules the post. */
  scheduledAt: isoDateTime.nullable().optional(),
  /** IANA zone the user scheduled in, kept for display only. */
  timeZone: z.string().max(64).optional(),
});

export type PublishPostInput = z.infer<typeof publishPostSchema>;

/** Start a direct-to-store upload; the browser then PUTs each part. */
export const startUploadSchema = z.object({
  fileName: z.string().min(1).max(255),
  mimeType: z.string().min(1).max(120),
  sizeBytes: z.number().int().positive(),
  kind: z.enum(['image', 'video']),
});

/** A draft's file that stayed on the user's device. */
export const localMediaNoteSchema = z.object({
  fileName: z.string().max(255),
  kind: z.enum(['image', 'video']),
});

export type LocalMediaNote = z.infer<typeof localMediaNoteSchema>;

const localMediaSchema = z.array(localMediaNoteSchema).max(35).optional();

export const createPostSchema = z.object({
  localMedia: localMediaSchema,
  body: z.string().max(63206).default(''),
  hashtags: z.array(z.string().max(120)).max(30).default([]),
  /** Accounts the post is prepared for. Empty is allowed for a plain draft. */
  socialAccountIds: z.array(uuidSchema).max(75).default([]),
  postType: postTypeSchema.default('text'),
  /** What each account gets, including its files. Preferred over socialAccountIds. */
  targets: z.array(publishTargetSchema).max(75).optional(),
  scheduledAt: isoDateTime.nullable().optional(),
  timeZone: z.string().max(64).optional(),
});

export const updatePostSchema = z.object({
  localMedia: localMediaSchema,
  body: z.string().max(63206).optional(),
  hashtags: z.array(z.string().max(120)).max(30).optional(),
  socialAccountIds: z.array(uuidSchema).max(75).optional(),
  postType: postTypeSchema.optional(),
  targets: z.array(publishTargetSchema).max(75).optional(),
  scheduledAt: isoDateTime.nullable().optional(),
  timeZone: z.string().max(64).optional(),
});

export const listPostsQuerySchema = z.object({
  /** `active` is what is being published right now, not what is scheduled for later. */
  status: z.enum(['all', 'draft', 'scheduled', 'published', 'failed', 'active']).default('all'),
  platform: platformSchema.optional(),
  q: z.string().trim().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().max(200).optional(),
});

export interface FieldError {
  field: string;
  message: string;
}

/**
 * Text-only checks, used while a draft is being written. Media rules are checked
 * by `validateVariantContent` when a post is actually prepared for publishing,
 * because a draft may legitimately be waiting for its image.
 */
export function validateVariantText(
  platform: PlatformKey,
  input: { body: string; hashtags: string[] },
): FieldError[] {
  const caps = PLATFORM_CAPABILITIES[platform];
  const errors: FieldError[] = [];

  if (input.body.length > caps.text.maxChars) {
    errors.push({
      field: 'body',
      message: `${caps.label} allows ${caps.text.maxChars.toLocaleString()} characters — this is ${input.body.length.toLocaleString()}.`,
    });
  }
  if (input.hashtags.length > caps.text.maxHashtags) {
    errors.push({
      field: 'hashtags',
      message: `${caps.label} allows ${caps.text.maxHashtags} hashtags — this has ${input.hashtags.length}.`,
    });
  }
  return errors;
}

export interface VariantValidationInput {
  body: string;
  hashtags: string[];
  linkUrl?: string | null;
  media: MediaItem[];
}

/**
 * Content checks shared by the composer and the API. The API calls this before
 * accepting a variant, so a client that skips the UI cannot store an invalid one.
 * Only checks that are true for every publishing path live here.
 */
export function validateVariantContent(
  platform: PlatformKey,
  input: VariantValidationInput,
): FieldError[] {
  const caps = PLATFORM_CAPABILITIES[platform];
  const errors: FieldError[] = [];

  if (input.body.length > caps.text.maxChars) {
    errors.push({
      field: 'body',
      message: `${caps.label} allows ${caps.text.maxChars.toLocaleString()} characters — this is ${input.body.length.toLocaleString()}.`,
    });
  }

  if (input.hashtags.length > caps.text.maxHashtags) {
    errors.push({
      field: 'hashtags',
      message: `${caps.label} allows ${caps.text.maxHashtags} hashtags — this has ${input.hashtags.length}.`,
    });
  }

  const images = input.media.filter((item) => item.kind === 'image');
  const videos = input.media.filter((item) => item.kind === 'video');

  if (input.media.length === 0) {
    if (!caps.media.allowsTextOnly) {
      errors.push({
        field: 'media',
        message: `${caps.label} needs an image or a video — text-only posts are not supported.`,
      });
    }
  } else {
    if (images.length > 0 && videos.length > 0) {
      errors.push({
        field: 'media',
        message: 'Use either images or a video, not both.',
      });
    }

    const rule = videos.length > 0 ? caps.media.video : caps.media.images;
    if (!rule) {
      errors.push({ field: 'media', message: `${caps.label} does not accept this media type.` });
    } else {
      const count = videos.length > 0 ? videos.length : images.length;
      if (count < rule.min || count > rule.max) {
        errors.push({
          field: 'media',
          message:
            rule.min === rule.max
              ? `${caps.label} accepts exactly ${rule.max} file${rule.max === 1 ? '' : 's'} here.`
              : `${caps.label} accepts ${rule.min}–${rule.max} files — this has ${count}.`,
        });
      }

      for (const item of input.media) {
        if (!rule.mimeTypes.includes(item.mimeType)) {
          errors.push({
            field: 'media',
            message: `${caps.label} does not accept ${item.mimeType}.`,
          });
        }
        if (item.sizeBytes > rule.maxBytesPerFile) {
          errors.push({
            field: 'media',
            message: `Each file must be ${Math.round(rule.maxBytesPerFile / (1024 * 1024))}MB or smaller on ${caps.label}.`,
          });
        }
        if (rule.durationSec && item.durationSec != null) {
          if (item.durationSec < rule.durationSec.min || item.durationSec > rule.durationSec.max) {
            errors.push({
              field: 'media',
              message: `Video must be ${rule.durationSec.min}–${rule.durationSec.max} seconds on ${caps.label}.`,
            });
          }
        }
        if (rule.aspect && item.width && item.height) {
          const ratio = item.width / item.height;
          if (ratio < rule.aspect.min || ratio > rule.aspect.max) {
            errors.push({
              field: 'media',
              message: `${caps.label} needs an aspect ratio between ${rule.aspect.min}:1 and ${rule.aspect.max}:1.`,
            });
          }
        }
      }
    }
  }

  return errors;
}

export function isPlatformKey(value: string): value is PlatformKey {
  return (PLATFORM_KEYS as readonly string[]).includes(value);
}
