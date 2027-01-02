/**
 * One capability config for every platform.
 *
 * The web composer reads this to show live checks; the API imports the same
 * object to reject invalid variants server-side. Numbers here are the limits we
 * enforce, not a copy of any marketing page: each adapter re-verifies its own
 * numbers against the platform's current documentation when that adapter is
 * built (phase 3+), and changing them here changes both sides at once.
 */

export const PLATFORM_KEYS = [
  'facebook',
  'instagram',
  'threads',
  'linkedin',
  'youtube',
  'tiktok',
  'x',
  'pinterest',
] as const;

export type PlatformKey = (typeof PLATFORM_KEYS)[number];

export type PlatformAvailabilityState = 'available' | 'not_configured' | 'coming_soon';

export interface MediaRule {
  /** How many files the platform accepts in one post. */
  min: number;
  max: number;
  /** MIME types the platform itself accepts, `image/*` style prefixes allowed. */
  mimeTypes: string[];
  /**
   * Input formats the browser can convert into `mimeTypes`. Absent means only
   * `mimeTypes` are accepted.
   */
  accepts?: string[];
  /** Hard per-file byte limit. */
  maxBytesPerFile: number;
  /** Aspect ratio range as width:height, e.g. { min: 0.8, max: 1.91 }. */
  aspect?: { min: number; max: number };
  /** Duration bounds for video, in seconds. */
  durationSec?: { min: number; max: number };
  /** True when the platform requires a JPEG re-encode. */
  requiresJpeg?: boolean;
  /** Largest picture, whichever way it is turned, in pixels. */
  maxPicture?: { short: number; long: number };
  /** What the stream itself must be. Absent means the platform documents nothing. */
  stream?: StreamRule;
}

/**
 * Requirements on the contents of a video file. Only what a platform documents is
 * listed: a field that is missing here is never a reason to convert a file.
 */
export interface StreamRule {
  /** Names as in `VideoHeader`. */
  videoCodecs: string[];
  audioCodecs?: string[];
  maxAudioChannels?: number;
  maxAudioSampleRate?: number;
  fps?: { min: number; max: number };
  /** Widest frame, in pixels, as displayed. */
  maxWidth?: number;
  /** Bounds that both sides must satisfy. */
  side?: { min: number; max: number };
  /** Average, in bits per second. */
  maxBitrate?: number;
  /** The MP4 index must come before the media data, in one piece. */
  indexFirst?: boolean;
}

export interface PlatformCapabilities {
  key: PlatformKey;
  label: string;
  /** Shorter label for chips and tabs. */
  shortLabel: string;
  /** What the user must have on the platform before connecting. */
  accountRequirement: string;
  /** Scopes requested during OAuth. */
  scopes: string[];
  /** Permissions shown in plain language during onboarding. */
  permissions: string[];
  /** Extra approval the platform requires before the feature works. */
  approvalRequirement: string | null;
  /**
   * True once publishing works for public users. Flip it when an adapter ships
   * and is approved: the logo row, pricing and the app all follow.
   */
  live: boolean;
  /** Environment variables that must be present for the adapter to run. */
  envKeys: string[];
  text: {
    maxChars: number;
    maxHashtags: number;
    supportsLinks: boolean;
    /** Shown when a link is not clickable on this platform. */
    linkNote: string | null;
  };
  media: {
    /** True when the platform can publish without media. */
    allowsTextOnly: boolean;
    images: MediaRule | null;
    video: MediaRule | null;
    /** Mixing images and video in one post is never supported. */
    notes: string[];
  };
  limits: {
    postsPer24h: number | null;
    /** Things the user should know before publishing. */
    notes: string[];
  };
  supports: {
    /** Live-post editing and deletion are only advertised when an adapter has them. */
    editPublished: boolean;
    deletePublished: boolean;
  };
  /** Which kinds of post this platform accepts through Kinsopa. */
  postTypes: {
    text: boolean;
    image: boolean;
    video: boolean;
    story: boolean;
  };
  /** Story media rules. Stories never carry a caption. Null when unsupported. */
  story: {
    image: MediaRule;
    video: MediaRule;
  } | null;
  /**
   * Vertical short-video rules, applied when a video is 9:16 (Reels). Feed video
   * rules in `media.video` apply otherwise.
   */
  reel: {
    durationSec: { min: number; max: number };
    minWidth: number;
    minHeight: number;
    fps?: { min: number; max: number };
  } | null;
  /** True when a post may carry more than one image as a carousel. */
  carousel: boolean;
}

/**
 * Platforms that are not shown anywhere in the product yet. X is kept in the
 * capability config so its adapter can be added later without touching the
 * shared contract, but it must not appear in the UI, in lists or in copy.
 */
export const HIDDEN_PLATFORM_KEYS: readonly PlatformKey[] = ['x'];

/** Every platform the product may show: all keys minus the hidden ones. */
export const VISIBLE_PLATFORM_KEYS: readonly PlatformKey[] = PLATFORM_KEYS.filter(
  (key) => !HIDDEN_PLATFORM_KEYS.includes(key),
);

/** The order platforms appear in wherever they are listed for the public. */
export const PLATFORM_DISPLAY_ORDER: readonly PlatformKey[] = [
  'instagram',
  'linkedin',
  'facebook',
  'tiktok',
  'youtube',
  'threads',
  'pinterest',
];

const MB = 1024 * 1024;
const GB = 1024 * MB;

/**
 * Videos the pipeline can turn into an MP4 when a platform does not take the file
 * as it is.
 */
const CONVERTIBLE_VIDEO = [
  'video/mp4',
  'video/quicktime',
  'video/webm',
  'video/x-matroska',
  'video/mp2t',
];

/**
 * Instagram's "Reel Specifications" and "Story Video Specifications" (IG User
 * Media reference), which are the same apart from length and size. Its "no edit
 * lists" line is left out: nearly every phone and editor writes one.
 */
const INSTAGRAM_STREAM: StreamRule = {
  videoCodecs: ['h264', 'hevc'],
  audioCodecs: ['aac'],
  maxAudioChannels: 2,
  maxAudioSampleRate: 48_000,
  fps: { min: 23, max: 60 },
  maxWidth: 1920,
  maxBitrate: 25_000_000,
  indexFirst: true,
};

/** Facebook's Reels Publishing API, "Video Specifications". */
const FACEBOOK_STREAM: StreamRule = {
  videoCodecs: ['h264', 'hevc', 'vp9', 'av1'],
  audioCodecs: ['aac'],
};

/**
 * Which mapping of TikTok's two commercial-content toggles a saved post was written
 * with. The composer swapped the two checkboxes before version 2, so a stored
 * `brandContentToggle` from then means "your brand is being promoted", not "paid
 * partnership". A post without this marker in its options is never published with a
 * disclosure: it has to be confirmed again first.
 */
export const TIKTOK_DISCLOSURE_VERSION = 2;

/** TikTok's "Content Posting API Media Requirements". It names no audio codec. */
const TIKTOK_STREAM: StreamRule = {
  videoCodecs: ['h264', 'hevc', 'vp8', 'vp9'],
  fps: { min: 23, max: 60 },
  side: { min: 360, max: 4096 },
};

export const PLATFORM_CAPABILITIES: Record<PlatformKey, PlatformCapabilities> = {
  facebook: {
    key: 'facebook',
    label: 'Facebook',
    shortLabel: 'Facebook',
    accountRequirement:
      'A Facebook Page in a business portfolio you can share with Kinsopa. Personal profiles are not supported.',
    /**
     * Facebook Login for Business with a System-user access token: the login
     * configuration carries these permissions and the Facebook Page asset, so
     * the authorize URL sends `config_id` instead of a scope list.
     */
    scopes: ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts'],
    permissions: [
      'List the Pages you manage',
      'Read engagement on your Pages',
      'Create posts on your Pages',
    ],
    approvalRequirement: null,
    live: true,
    /** The Meta app credentials plus the Facebook Pages login configuration. */
    envKeys: ['FACEBOOK_APP_ID', 'FACEBOOK_APP_SECRET', 'FACEBOOK_LOGIN_CONFIG_ID'],
    text: {
      maxChars: 63206,
      maxHashtags: 30,
      supportsLinks: true,
      linkNote: null,
    },
    media: {
      allowsTextOnly: true,
      images: {
        min: 1,
        max: 10,
        // Facebook Pages take JPEG and PNG as they are. WebP is not a Page photo
        // format, so it is converted to JPEG (see planMedia).
        mimeTypes: ['image/jpeg', 'image/png'],
        accepts: ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'],
        maxBytesPerFile: 10 * MB,
      },
      video: {
        min: 1,
        max: 1,
        mimeTypes: ['video/mp4', 'video/quicktime'],
        accepts: CONVERTIBLE_VIDEO,
        stream: FACEBOOK_STREAM,
        maxBytesPerFile: 4 * GB,
        durationSec: { min: 1, max: 14400 },
      },
      notes: ['Images and video cannot be combined in one Facebook post.'],
    },
    postTypes: { text: true, image: true, video: true, story: true },
    story: {
      image: {
        min: 1,
        max: 1,
        mimeTypes: ['image/jpeg', 'image/png'],
        accepts: ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'],
        maxBytesPerFile: 10 * MB,
      },
      video: {
        min: 1,
        max: 1,
        mimeTypes: ['video/mp4', 'video/quicktime'],
        accepts: CONVERTIBLE_VIDEO,
        stream: FACEBOOK_STREAM,
        maxBytesPerFile: 4 * GB,
        durationSec: { min: 3, max: 60 },
      },
    },
    reel: {
      durationSec: { min: 3, max: 90 },
      minWidth: 540,
      minHeight: 960,
      fps: { min: 24, max: 60 },
    },
    carousel: true,
    limits: {
      postsPer24h: null,
      notes: ['Pages only — a personal profile cannot be posted to through the API.'],
    },
    supports: { editPublished: false, deletePublished: false },
  },

  instagram: {
    key: 'instagram',
    label: 'Instagram',
    shortLabel: 'Instagram',
    accountRequirement: 'Requires Instagram Business or Creator profile.',
    /**
     * Instagram API with Unified Login. The login dialog asks for what the App
     * Dashboard configuration lists, so these are recorded with the account and
     * used when the token is re-issued — the authorize URL sends `config_id`
     * instead. They are the `instagram_*` permissions, not `instagram_business_*`.
     */
    scopes: ['instagram_basic', 'instagram_content_publish'],
    permissions: [
      'Read your Instagram professional account',
      'Create media on your behalf',
    ],
    approvalRequirement:
      'Instagram content publishing requires Meta app review before non-test accounts can publish.',
    live: true,
    /** The Meta app id/secret plus the login configuration created for Instagram. */
    envKeys: ['INSTAGRAM_APP_ID', 'INSTAGRAM_APP_SECRET', 'INSTAGRAM_LOGIN_CONFIG_ID'],
    text: {
      maxChars: 2200,
      maxHashtags: 30,
      supportsLinks: false,
      linkNote: 'Links in an Instagram caption are not clickable. Add the link in your bio.',
    },
    media: {
      allowsTextOnly: false,
      images: {
        min: 1,
        max: 20,
        mimeTypes: ['image/jpeg'],
        accepts: ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'],
        maxBytesPerFile: 8 * MB,
        aspect: { min: 0.8, max: 1.91 },
        requiresJpeg: true,
      },
      video: {
        min: 1,
        max: 1,
        mimeTypes: ['video/mp4', 'video/quicktime'],
        accepts: CONVERTIBLE_VIDEO,
        stream: INSTAGRAM_STREAM,
        // Reels accept up to 300 MB (story video is still capped at 100 MB below).
        maxBytesPerFile: 300 * MB,
        durationSec: { min: 3, max: 900 },
        aspect: { min: 0.01, max: 10 },
      },
      notes: [
        'Instagram requires JPEG images — PNG and WebP are converted before they are sent.',
        'Every Instagram post needs at least one image or video.',
      ],
    },
    postTypes: { text: false, image: true, video: true, story: true },
    story: {
      image: {
        min: 1,
        max: 1,
        mimeTypes: ['image/jpeg'],
        accepts: ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'],
        maxBytesPerFile: 8 * MB,
        requiresJpeg: true,
      },
      video: {
        min: 1,
        max: 1,
        mimeTypes: ['video/mp4', 'video/quicktime'],
        accepts: CONVERTIBLE_VIDEO,
        stream: INSTAGRAM_STREAM,
        maxBytesPerFile: 100 * MB,
        durationSec: { min: 3, max: 60 },
        aspect: { min: 0.1, max: 10 },
      },
    },
    reel: null,
    carousel: true,
    limits: {
      // Meta's docs disagree: the content-publishing rate-limit section says 100,
      // while `media_publish`, the carousel limitations and `quota_total` all say
      // 50. The runtime-observable one (`config.quota_total`) is 50, so that is
      // the number to plan against; the adapter surfaces the provider's own error.
      postsPer24h: 50,
      notes: [
        'Carousels count as one post and can hold up to 20 items.',
        'Meta documents both 50 and 100 posts per 24 hours; quota_total reports 50.',
      ],
    },
    supports: { editPublished: false, deletePublished: false },
  },

  threads: {
    key: 'threads',
    label: 'Threads',
    shortLabel: 'Threads',
    accountRequirement: 'A Threads account. Profiles are public or private as you set them there.',
    scopes: ['threads_basic', 'threads_content_publish'],
    permissions: ['Read your Threads profile', 'Create posts on your behalf'],
    approvalRequirement: null,
    live: false,
    envKeys: ['THREADS_APP_ID', 'THREADS_APP_SECRET'],
    text: {
      maxChars: 500,
      maxHashtags: 1,
      supportsLinks: true,
      linkNote: null,
    },
    media: {
      allowsTextOnly: true,
      images: {
        min: 1,
        max: 20,
        mimeTypes: ['image/jpeg', 'image/png', 'image/webp'],
        maxBytesPerFile: 8 * MB,
      },
      video: {
        min: 1,
        max: 1,
        mimeTypes: ['video/mp4', 'video/quicktime'],
        maxBytesPerFile: 500 * MB,
        durationSec: { min: 1, max: 300 },
      },
      notes: ['A carousel holds 2–20 items.'],
    },
    postTypes: { text: true, image: true, video: true, story: false },
    story: null,
    reel: null,
    carousel: true,
    limits: {
      postsPer24h: 250,
      notes: ['500 characters per post, including hashtags.'],
    },
    supports: { editPublished: false, deletePublished: false },
  },

  linkedin: {
    key: 'linkedin',
    label: 'LinkedIn',
    shortLabel: 'LinkedIn',
    accountRequirement:
      'Your personal LinkedIn profile. Company Pages need Community Management API approval.',
    scopes: ['w_member_social', 'openid', 'profile'],
    permissions: ['Read your basic profile', 'Create posts on your profile'],
    approvalRequirement:
      'Posting to LinkedIn Company Pages requires Community Management API approval.',
    live: false,
    envKeys: ['LINKEDIN_CLIENT_ID', 'LINKEDIN_CLIENT_SECRET'],
    text: {
      maxChars: 3000,
      maxHashtags: 5,
      supportsLinks: true,
      linkNote: null,
    },
    media: {
      allowsTextOnly: true,
      images: {
        min: 1,
        max: 20,
        mimeTypes: ['image/jpeg', 'image/png', 'image/gif'],
        maxBytesPerFile: 10 * MB,
      },
      video: {
        min: 1,
        max: 1,
        mimeTypes: ['video/mp4'],
        maxBytesPerFile: 200 * MB,
        durationSec: { min: 3, max: 900 },
      },
      notes: ['Images and video cannot be combined in one LinkedIn post.'],
    },
    postTypes: { text: true, image: true, video: true, story: false },
    story: null,
    reel: null,
    carousel: true,
    limits: {
      postsPer24h: null,
      notes: ['Access tokens expire after 60 days — Kinsopa prompts you to reconnect.'],
    },
    supports: { editPublished: false, deletePublished: false },
  },

  youtube: {
    key: 'youtube',
    label: 'YouTube',
    shortLabel: 'YouTube',
    accountRequirement: 'Your YouTube channel. Uploads count against the project’s daily quota.',
    scopes: ['https://www.googleapis.com/auth/youtube.upload'],
    permissions: ['Upload videos to your channel'],
    approvalRequirement:
      'The Google Cloud project must have the YouTube Data API v3 enabled and be verified for uploads beyond test users.',
    live: false,
    envKeys: ['YOUTUBE_CLIENT_ID', 'YOUTUBE_CLIENT_SECRET'],
    text: {
      maxChars: 5000,
      maxHashtags: 15,
      supportsLinks: true,
      linkNote: null,
    },
    media: {
      allowsTextOnly: false,
      images: null,
      video: {
        min: 1,
        max: 1,
        mimeTypes: ['video/mp4', 'video/quicktime', 'video/webm'],
        maxBytesPerFile: 128 * GB,
        durationSec: { min: 1, max: 43200 },
      },
      notes: ['Video only. Visibility and "made for kids" must be set explicitly.'],
    },
    postTypes: { text: false, image: false, video: true, story: false },
    story: null,
    reel: null,
    carousel: false,
    limits: {
      postsPer24h: null,
      notes: ['Uploads share one daily quota of 10,000 units across the whole project.'],
    },
    supports: { editPublished: false, deletePublished: false },
  },

  tiktok: {
    key: 'tiktok',
    label: 'TikTok',
    shortLabel: 'TikTok',
    accountRequirement: 'A TikTok account.',
    scopes: ['user.info.basic', 'video.publish', 'video.upload'],
    permissions: ['Read your profile nickname and avatar', 'Upload and post videos'],
    approvalRequirement:
      'Unaudited TikTok apps can only post privately (SELF_ONLY). Public posting needs TikTok approval.',
    live: true,
    envKeys: ['TIKTOK_CLIENT_KEY', 'TIKTOK_CLIENT_SECRET'],
    text: {
      maxChars: 2200,
      maxHashtags: 20,
      supportsLinks: false,
      linkNote: 'TikTok captions do not carry clickable links.',
    },
    media: {
      allowsTextOnly: false,
      images: {
        min: 1,
        max: 35,
        // TikTok photo posts take WebP or JPEG. PNG is accepted here and converted,
        // because TikTok rejects a PNG with `file_format_check_failed`.
        mimeTypes: ['image/jpeg', 'image/webp'],
        accepts: ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'],
        maxBytesPerFile: 20 * MB,
        // "Picture size <= 1080p": a 1080×1920 frame, whichever way it is turned.
        maxPicture: { short: 1080, long: 1920 },
      },
      video: {
        min: 1,
        max: 1,
        mimeTypes: ['video/mp4', 'video/quicktime', 'video/webm'],
        accepts: CONVERTIBLE_VIDEO,
        stream: TIKTOK_STREAM,
        maxBytesPerFile: 4 * GB,
        // The documented ceiling. The binding limit is per creator
        // (`max_video_post_duration_sec`, often 180 s); the adapter checks it.
        durationSec: { min: 1, max: 600 },
      },
      notes: [
        'Privacy must be chosen explicitly for every TikTok post.',
        'By posting, you agree to TikTok\'s Music Usage Confirmation.',
      ],
    },
    postTypes: { text: false, image: true, video: true, story: false },
    story: null,
    reel: null,
    carousel: true,
    limits: {
      // TikTok's own guidance is ~15 posts per creator per day, shared by every
      // API client; an unaudited app may post for at most 5 users in 24 hours.
      postsPer24h: 15,
      notes: [
        'Unaudited apps post privately only, and for at most 5 users in 24 hours — Kinsopa labels this before you publish.',
      ],
    },
    supports: { editPublished: false, deletePublished: false },
  },

  /**
   * Hidden from the product (see HIDDEN_PLATFORM_KEYS). The capability config is
   * kept so the adapter can be switched on later; nothing reads it while hidden.
   */
  x: {
    key: 'x',
    label: 'X',
    shortLabel: 'X',
    accountRequirement: 'An X account.',
    scopes: ['tweet.read', 'tweet.write', 'users.read', 'offline.access'],
    permissions: ['Read your profile', 'Create posts on your behalf'],
    approvalRequirement:
      'X charges per post, and more when a post contains a link. Kinsopa keeps this off until metering and per-plan allowances are live.',
    live: false,
    envKeys: ['X_CLIENT_ID', 'X_CLIENT_SECRET'],
    text: {
      maxChars: 280,
      maxHashtags: 10,
      supportsLinks: true,
      linkNote: 'Posts containing links are billed at a higher rate by X.',
    },
    media: {
      allowsTextOnly: true,
      images: {
        min: 1,
        max: 4,
        mimeTypes: ['image/jpeg', 'image/png', 'image/gif', 'image/webp'],
        maxBytesPerFile: 5 * MB,
      },
      video: {
        min: 1,
        max: 1,
        mimeTypes: ['video/mp4'],
        maxBytesPerFile: 512 * MB,
        durationSec: { min: 1, max: 140 },
      },
      notes: ['Up to 4 images, or one video — never both.'],
    },
    postTypes: { text: true, image: true, video: true, story: false },
    story: null,
    reel: null,
    carousel: true,
    limits: {
      postsPer24h: null,
      notes: ['Every post is charged by X. Not available on any plan yet.'],
    },
    supports: { editPublished: false, deletePublished: false },
  },

  pinterest: {
    key: 'pinterest',
    label: 'Pinterest',
    shortLabel: 'Pinterest',
    accountRequirement: 'A Pinterest business account with at least one board.',
    scopes: ['boards:read', 'pins:read', 'pins:write'],
    permissions: ['Read your boards', 'Create Pins on your boards'],
    approvalRequirement:
      'Trial access Pins are visible only to their creator until Pinterest grants standard access.',
    live: false,
    envKeys: ['PINTEREST_CLIENT_ID', 'PINTEREST_CLIENT_SECRET'],
    text: {
      maxChars: 500,
      maxHashtags: 5,
      supportsLinks: true,
      linkNote: null,
    },
    media: {
      allowsTextOnly: false,
      images: {
        min: 1,
        max: 1,
        mimeTypes: ['image/jpeg', 'image/png', 'image/webp'],
        maxBytesPerFile: 20 * MB,
        aspect: { min: 0.5, max: 1 },
      },
      video: {
        min: 1,
        max: 1,
        mimeTypes: ['video/mp4', 'video/quicktime'],
        maxBytesPerFile: 2 * GB,
        durationSec: { min: 4, max: 900 },
      },
      notes: ['Every Pin needs an image or a video, and a board.'],
    },
    postTypes: { text: false, image: true, video: true, story: false },
    story: null,
    reel: null,
    carousel: false,
    limits: {
      postsPer24h: null,
      notes: ['Trial access Pins are only visible to you.'],
    },
    supports: { editPublished: false, deletePublished: false },
  },
};

/** A platform is usable only when every env key it needs is present. */
export function isPlatformConfigured(
  key: PlatformKey,
  env: Record<string, string | undefined>,
): boolean {
  return PLATFORM_CAPABILITIES[key].envKeys.every((name) => {
    const value = env[name];
    return typeof value === 'string' && value.trim().length > 0;
  });
}

export interface PlatformAvailability {
  key: PlatformKey;
  state: PlatformAvailabilityState;
  /** Human reason shown when the platform is not available. */
  reason: string | null;
  missingEnvKeys: string[];
}

/**
 * Public availability for one platform. Never returns secrets — only names of
 * missing configuration and the approval text, both of which are safe to show.
 */
export function platformAvailability(
  key: PlatformKey,
  env: Record<string, string | undefined>,
  options: { enabledByFlag?: boolean } = {},
): PlatformAvailability {
  const caps = PLATFORM_CAPABILITIES[key];
  const missingEnvKeys = caps.envKeys.filter((name) => {
    const value = env[name];
    return !(typeof value === 'string' && value.trim().length > 0);
  });

  if (options.enabledByFlag === false) {
    return {
      key,
      state: 'coming_soon',
      reason: `${caps.label} is coming soon.`,
      missingEnvKeys,
    };
  }

  if (missingEnvKeys.length > 0) {
    return {
      key,
      state: 'not_configured',
      reason: `${caps.label} is coming soon.`,
      missingEnvKeys,
    };
  }

  return { key, state: 'available', reason: null, missingEnvKeys: [] };
}

export function platformLabel(key: PlatformKey): string {
  return PLATFORM_CAPABILITIES[key].label;
}
