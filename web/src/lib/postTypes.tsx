import { AlignLeft, Image as ImageIcon, Video, CircleDot, type LucideIcon } from 'lucide-react';
import {
  PLATFORM_CAPABILITIES,
  platformsForPostType,
  type PlatformKey,
  type PostDTO,
} from '@kinsopa/shared';

export type PostTypeKey = 'text' | 'image' | 'video' | 'story';

export interface PostTypeDefinition {
  key: PostTypeKey;
  label: string;
  /** The one-word name used in compact shortcuts. */
  shortLabel: string;
  /** The line under the title on the create page. */
  description: string;
  icon: LucideIcon;
  /** Every platform whose capability config accepts this kind of post. */
  platforms: readonly PlatformKey[];
  /** The subset that can actually publish today. */
  livePlatforms: readonly PlatformKey[];
}

/** The type list is derived from the capability config, never written twice. */
function define(
  key: PostTypeKey,
  label: string,
  shortLabel: string,
  description: string,
  icon: LucideIcon,
): PostTypeDefinition {
  const platforms = platformsForPostType(key);
  return {
    key,
    label,
    shortLabel,
    description,
    icon,
    platforms,
    livePlatforms: platforms.filter((platform) => PLATFORM_CAPABILITIES[platform].live),
  };
}

export const POST_TYPES: readonly PostTypeDefinition[] = [
  define('text', 'Text Post', 'Text', 'Words only. The fastest way to show up everywhere.', AlignLeft),
  define('image', 'Image Post', 'Image', 'One picture with a caption, sized for each network.', ImageIcon),
  define('video', 'Video Post', 'Video', 'A clip with its caption, including YouTube.', Video),
  define('story', 'Story Post', 'Story', 'A vertical story that disappears after a day.', CircleDot),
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
  return isPostType(value) ? value : (post?.postType ?? 'text');
}
