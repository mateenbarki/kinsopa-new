import { AlignLeft, Image as ImageIcon, Video, CircleDot, type LucideIcon } from 'lucide-react';
import type { PlatformKey, PostDTO } from '@kinsopa/shared';

export type PostTypeKey = 'text' | 'image' | 'video' | 'story';

export interface PostTypeDefinition {
  key: PostTypeKey;
  label: string;
  /** The one-word name used in compact shortcuts. */
  shortLabel: string;
  /** The line under the title on the create page. */
  description: string;
  icon: LucideIcon;
  /** Platforms that can carry this kind of post. */
  platforms: readonly PlatformKey[];
}

const IMAGE_PLATFORMS: readonly PlatformKey[] = [
  'x',
  'instagram',
  'linkedin',
  'facebook',
  'tiktok',
  'threads',
  'pinterest',
];

export const POST_TYPES: readonly PostTypeDefinition[] = [
  {
    key: 'text',
    shortLabel: 'Text',
    label: 'Text Post',
    description: 'Words only. The fastest way to show up everywhere.',
    icon: AlignLeft,
    platforms: ['x', 'linkedin', 'facebook', 'threads'],
  },
  {
    key: 'image',
    shortLabel: 'Image',
    label: 'Image Post',
    description: 'One picture with a caption, sized for each network.',
    icon: ImageIcon,
    platforms: IMAGE_PLATFORMS,
  },
  {
    key: 'video',
    shortLabel: 'Video',
    label: 'Video Post',
    description: 'A clip with its caption, including YouTube.',
    icon: Video,
    platforms: [...IMAGE_PLATFORMS, 'youtube'],
  },
  {
    key: 'story',
    shortLabel: 'Story',
    label: 'Story Post',
    description: 'A vertical story that disappears after a day.',
    icon: CircleDot,
    platforms: ['instagram', 'facebook'],
  },
];

export function isPostType(value: unknown): value is PostTypeKey {
  return POST_TYPES.some((type) => type.key === value);
}

export function getPostType(key: unknown): PostTypeDefinition {
  return POST_TYPES.find((type) => type.key === key) ?? POST_TYPES[0]!;
}

/** The type is stored on the post's original variant; older drafts are text. */
export function postTypeOf(post: PostDTO | undefined): PostTypeKey {
  const original = post?.variants.find((variant) => variant.isOriginal) ?? post?.variants[0];
  const value = original?.options?.postType;
  return isPostType(value) ? value : 'text';
}
