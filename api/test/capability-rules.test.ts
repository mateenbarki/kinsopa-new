import { describe, expect, it } from 'vitest';
import {
  PLATFORM_CAPABILITIES,
  captionLimitFor,
  checkTarget,
  mediaRuleFor,
  platformsForPostType,
  renderProfileFor,
  supportsPostType,
  type MediaFacts,
} from '@kinsopa/shared';

const image = (overrides: Partial<MediaFacts> = {}): MediaFacts => ({
  kind: 'image',
  mimeType: 'image/jpeg',
  sizeBytes: 1_000_000,
  width: 1080,
  height: 1350,
  ...overrides,
});

const video = (overrides: Partial<MediaFacts> = {}): MediaFacts => ({
  kind: 'video',
  mimeType: 'video/mp4',
  sizeBytes: 5_000_000,
  width: 1080,
  height: 1920,
  durationSec: 12,
  ...overrides,
});

describe('post type matrix', () => {
  it('comes from the one capability config', () => {
    expect(supportsPostType('instagram', 'text')).toBe(false);
    expect(supportsPostType('facebook', 'text')).toBe(true);
    expect(supportsPostType('tiktok', 'story')).toBe(false);
    expect(platformsForPostType('story')).toEqual(['instagram', 'facebook']);
    expect(platformsForPostType('text')).toEqual(['linkedin', 'facebook', 'threads']);
  });

  it('keeps coming-soon platforms out of the composer matrix', () => {
    // They still declare capabilities, but the composer only offers live ones.
    expect(PLATFORM_CAPABILITIES.youtube.postTypes.video).toBe(true);
    expect(PLATFORM_CAPABILITIES.youtube.live).toBe(false);
    expect(PLATFORM_CAPABILITIES.linkedin.live).toBe(false);
  });

  it('gives stories their own media rules and no caption', () => {
    const story = mediaRuleFor('instagram', 'story');
    expect(story.image?.max).toBe(1);
    expect(story.video?.durationSec).toEqual({ min: 3, max: 60 });
    expect(captionLimitFor('instagram', 'story')).toBe(0);
    expect(captionLimitFor('instagram', 'image')).toBe(2200);
    expect(captionLimitFor('tiktok', 'image')).toBe(90);
  });
});

describe('checkTarget', () => {
  it('blocks a text-only post on a platform that needs media', () => {
    const issues = checkTarget({ platform: 'instagram', postType: 'text', caption: 'Hi', media: [] });
    expect(issues).toHaveLength(1);
    expect(issues[0]!.message).toContain('text-only');
  });

  it('needs a caption and reports the platform limit', () => {
    expect(
      checkTarget({ platform: 'facebook', postType: 'text', caption: '   ', media: [] })[0]?.message,
    ).toContain('needs some text');
    const long = checkTarget({
      platform: 'instagram',
      postType: 'image',
      caption: 'x'.repeat(2201),
      media: [image()],
    });
    expect(long[0]?.message).toContain('the limit is 2,200');
  });

  it('accepts a JPEG inside Instagram’s ratio range and rejects a wide one', () => {
    expect(
      checkTarget({ platform: 'instagram', postType: 'image', caption: 'Hi', media: [image()] }),
    ).toHaveLength(0);
    const wide = checkTarget({
      platform: 'instagram',
      postType: 'image',
      caption: 'Hi',
      media: [image({ width: 1920, height: 800 })],
    });
    expect(wide[0]?.message).toContain('Crop or pad it to fit');
  });

  it('allows an out-of-range ratio once the user chose a fit', () => {
    expect(
      checkTarget({
        platform: 'instagram',
        postType: 'image',
        caption: 'Hi',
        media: [image({ width: 1920, height: 800, fit: 'pad' })],
      }),
    ).toHaveLength(0);
  });

  it('enforces Instagram’s 8 MB image limit', () => {
    const issues = checkTarget({
      platform: 'instagram',
      postType: 'image',
      caption: 'Hi',
      media: [image({ sizeBytes: 9 * 1024 * 1024 })],
    });
    expect(issues[0]?.message).toContain('the limit is 8 MB');
  });

  it('counts carousel items against the platform maximum', () => {
    const images = Array.from({ length: 21 }, () => image());
    const issues = checkTarget({ platform: 'instagram', postType: 'image', caption: 'Hi', media: images });
    expect(issues.some((issue) => issue.message.includes('up to 20 files'))).toBe(true);
  });

  it('judges a 9:16 video as a Facebook Reel and blocks one over 90 s', () => {
    const ok = checkTarget({
      platform: 'facebook',
      postType: 'video',
      caption: 'Hi',
      media: [video({ durationSec: 60 })],
    });
    expect(ok).toHaveLength(0);

    const tooLong = checkTarget({
      platform: 'facebook',
      postType: 'video',
      caption: 'Hi',
      media: [video({ durationSec: 200 })],
    });
    expect(tooLong[0]?.message).toContain('the limit is 1 min 30 s');
  });

  it('blocks a Facebook Reel below the minimum resolution', () => {
    const issues = checkTarget({
      platform: 'facebook',
      postType: 'video',
      caption: 'Hi',
      media: [video({ width: 480, height: 854 })],
    });
    expect(issues.some((issue) => issue.message.includes('540×960'))).toBe(true);
  });

  it('needs exactly one file for a story and takes no caption', () => {
    const two = checkTarget({
      platform: 'instagram',
      postType: 'story',
      caption: 'ignored',
      media: [image({ width: 1080, height: 1920 }), image({ width: 1080, height: 1920 })],
    });
    expect(two.some((issue) => issue.message.includes('exactly one file'))).toBe(true);

    expect(
      checkTarget({
        platform: 'instagram',
        postType: 'story',
        caption: '',
        media: [image({ width: 1080, height: 1920 })],
      }),
    ).toHaveLength(0);
  });

  it('refuses to mix images and video in one target', () => {
    const issues = checkTarget({
      platform: 'facebook',
      postType: 'image',
      caption: 'Hi',
      media: [image(), video()],
    });
    expect(issues[0]?.message).toContain('not both');
  });

  it('accepts a convertible PNG where the platform wants JPEG', () => {
    expect(
      checkTarget({
        platform: 'instagram',
        postType: 'image',
        caption: 'Hi',
        media: [image({ mimeType: 'image/png' })],
      }),
    ).toHaveLength(0);
    expect(
      checkTarget({
        platform: 'instagram',
        postType: 'image',
        caption: 'Hi',
        media: [image({ mimeType: 'application/pdf' })],
      })[0]?.message,
    ).toContain('accepts image/jpeg');
  });

  // Verified against the providers' own docs: TikTok rejects a PNG with
  // `file_format_check_failed`, and a Facebook Page photo is not a WebP.
  it('converts a PNG for TikTok photos instead of sending it', () => {
    expect(
      checkTarget({
        platform: 'tiktok',
        postType: 'image',
        caption: 'Hi',
        media: [image({ mimeType: 'image/png' })],
      }),
    ).toHaveLength(0);
    expect(mediaRuleFor('tiktok', 'image').image?.mimeTypes).toEqual([
      'image/jpeg',
      'image/webp',
    ]);
  });

  it('converts a WebP for a Facebook Page photo instead of sending it', () => {
    expect(
      checkTarget({
        platform: 'facebook',
        postType: 'image',
        caption: 'Hi',
        media: [image({ mimeType: 'image/webp' })],
      }),
    ).toHaveLength(0);
    expect(mediaRuleFor('facebook', 'image').image?.mimeTypes).not.toContain('image/webp');
  });

  it('plans for the documented daily quotas', () => {
    expect(PLATFORM_CAPABILITIES.instagram.limits.postsPer24h).toBe(50);
    expect(PLATFORM_CAPABILITIES.tiktok.limits.postsPer24h).toBe(15);
  });
});

describe('renderProfileFor', () => {
  it('renders JPEG for images and H.264 MP4 for video', () => {
    expect(renderProfileFor('instagram', 'image', 'image', null).mime).toBe('image/jpeg');
    expect(renderProfileFor('instagram', 'video', 'video', null).mime).toBe('video/mp4');
  });

  it('targets 9:16 and a taller bound for stories', () => {
    const story = renderProfileFor('instagram', 'story', 'image', null);
    expect(story.targetRatio).toBeCloseTo(9 / 16);
    expect(story.maxEdge).toBe(1920);
  });

  it('only fixes a ratio when the user chose a fit', () => {
    expect(renderProfileFor('instagram', 'image', 'image', null).targetRatio).toBeNull();
    expect(renderProfileFor('instagram', 'image', 'image', 'crop').padToRatio).toBe(true);
  });
});
