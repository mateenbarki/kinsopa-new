/**
 * What has to happen to a file before one destination can publish it.
 *
 * Passing the original through is the default. A file is converted only when a
 * documented requirement of the destination, or the user's own crop/pad choice,
 * makes it necessary — and then only the part that is wrong: a video whose index
 * is in the wrong place is re-wrapped, not re-encoded.
 *
 * Everything here is pure. The composer calls it while the user edits, the
 * publishing run calls it to decide what to prepare, and the API calls it again on
 * the facts it read itself from the uploaded file, so a browser that skipped its
 * own checks gains nothing.
 */

import {
  PLATFORM_CAPABILITIES,
  type MediaRule,
  type PlatformKey,
} from '../platforms.js';
import {
  formatBytes,
  formatRatio,
  mediaRuleFor,
  mimeAllowed,
  type MediaFacts,
  type PostTypeKey,
} from '../postRules.js';

export type RatioMode = 'crop' | 'pad';

export type ConversionReasonCode =
  | 'format'
  | 'aspect_ratio'
  | 'story_frame'
  | 'picture_size'
  | 'file_size'
  | 'video_codec'
  | 'audio_format'
  | 'frame_rate'
  | 'bitrate'
  | 'index_position';

export interface ConversionReason {
  code: ConversionReasonCode;
  /** Completes "Instagram …". */
  message: string;
}

export interface ImageProfile {
  kind: 'image';
  mime: 'image/jpeg';
  width: number;
  height: number;
  /** How the source is placed in the output. Null keeps its own shape. */
  mode: RatioMode | null;
  /** Shown behind padding and through transparency, which JPEG cannot store. */
  background: string;
  /** The output must not exceed this; quality gives way before size does. */
  maxBytes: number;
}

export interface VideoProfile {
  kind: 'video';
  mime: 'video/mp4' | 'video/quicktime';
  /**
   * `index` only moves the MP4 index to the front, `remux` changes the container
   * and keeps the streams, `transcode` re-encodes what is marked below.
   */
  operation: 'index' | 'remux' | 'transcode';
  video: 'copy' | 'h264';
  audio: 'copy' | 'aac';
  width: number;
  height: number;
  mode: RatioMode | null;
  /** Null keeps the source's own frame rate. */
  fps: number | null;
  /** Bits per second; null when the video stream is copied. */
  videoBitrate: number | null;
  maxBytes: number;
}

export type OutputProfile = ImageProfile | VideoProfile;

export interface MediaPlan {
  /**
   * `original`: publish the file unchanged. `convert`: publish `profile` instead.
   * `blocked`: nothing we make of this file would be accepted — `checkTarget` on
   * `output` says why.
   */
  action: 'original' | 'convert' | 'blocked';
  reasons: ConversionReason[];
  profile: OutputProfile | null;
  /** The facts of what the destination would receive. */
  output: MediaFacts;
}

export interface PlanInput {
  facts: MediaFacts;
  platform: PlatformKey;
  postType: PostTypeKey;
  /** The server's own upload limit, when it is known. */
  uploadLimitBytes?: number | null;
}

const STORY_RATIO = 9 / 16;
const STORY_FRAME_HEIGHT = 1920;
const RATIO_TOLERANCE = 0.005;
/** A story this close to 9:16 fills the frame; it is not worth a conversion. */
const STORY_TOLERANCE = 0.01;
/** Measured frame rates are averages: 23.976 and 29.97 are not out of range. */
const FPS_TOLERANCE = 0.5;
const BITRATE_TOLERANCE = 1.02;
const REEL_TOLERANCE = 0.06;

const AUDIO_BITRATE = 160_000;
/** Below this many bits per pixel H.264 falls apart, so the file is refused. */
const MIN_BITS_PER_PIXEL = 0.02;

const even = (value: number): number => Math.max(2, Math.round(value / 2) * 2);
const evenUp = (value: number): number => Math.max(2, Math.ceil(value / 2 - 1e-9) * 2);
const evenDown = (value: number): number => Math.max(2, Math.floor(value / 2 + 1e-9) * 2);

interface Size {
  width: number;
  height: number;
}

/**
 * The frame of ratio `target` that keeps most of the picture. Rounding always
 * leans inside the allowed range, so a 4:5 minimum can never come out at 0.7998.
 */
export function frameFor(source: Size, target: number, mode: RatioMode): Size {
  const width = even(source.width);
  const height = even(source.height);
  const tooTall = source.width / source.height < target;
  if (mode === 'pad') {
    return tooTall
      ? { width: evenUp(height * target), height }
      : { width, height: evenUp(width / target) };
  }
  return tooTall
    ? { width, height: evenDown(width / target) }
    : { width: evenDown(height * target), height };
}

/** What an H.264 encode of this frame needs to look like the source. */
function qualityBitrate(size: Size, fps: number, source: number | null): number {
  const wanted = Math.min(Math.max(size.width * size.height * fps * 0.1, 1_000_000), 20_000_000);
  // H.264 needs more room than HEVC or VP9 for the same picture, but never
  // several times what the source had to begin with.
  return source ? Math.min(wanted, Math.max(source * 1.8, 1_000_000)) : wanted;
}

function blocked(facts: MediaFacts): MediaPlan {
  return { action: 'blocked', reasons: [], profile: null, output: facts };
}

const original = (facts: MediaFacts): MediaPlan => ({
  action: 'original',
  reasons: [],
  profile: null,
  output: facts,
});

export function planMedia(input: PlanInput): MediaPlan {
  const { facts, platform, postType } = input;
  const rules = mediaRuleFor(platform, postType);
  const rule = facts.kind === 'image' ? rules.image : rules.video;
  if (!rule || !mimeAllowed(facts, rule)) return blocked(facts);

  const limit = Math.min(rule.maxBytesPerFile, input.uploadLimitBytes ?? Infinity);
  if (!facts.width || !facts.height) {
    const acceptable = rule.mimeTypes.includes(facts.mimeType) && facts.sizeBytes <= limit;
    return acceptable ? original(facts) : blocked(facts);
  }

  const source = { width: facts.width, height: facts.height };
  const reasons: ConversionReason[] = [];

  // Shape first: it decides the size everything after it works with.
  const ratio = source.width / source.height;
  let size: Size = source;
  let mode: RatioMode | null = null;
  if (postType === 'story') {
    if (Math.abs(ratio - STORY_RATIO) > STORY_TOLERANCE) {
      mode = facts.fit ?? 'pad';
      size = frameFor(source, STORY_RATIO, mode);
      // The frame is new either way, and a story is shown at 1080×1920: padding a
      // landscape photo at full width would only add millions of blank pixels.
      if (size.height > STORY_FRAME_HEIGHT) {
        size = { width: even(STORY_FRAME_HEIGHT * STORY_RATIO), height: STORY_FRAME_HEIGHT };
      }
      reasons.push({ code: 'story_frame', message: 'stories are 9:16' });
    }
  } else if (rule.aspect) {
    const { min, max } = rule.aspect;
    if (ratio < min - RATIO_TOLERANCE || ratio > max + RATIO_TOLERANCE) {
      // Never cropped or padded without the user saying which.
      if (!facts.fit) return blocked(facts);
      mode = facts.fit;
      size = frameFor(source, ratio < min ? min : max, mode);
      reasons.push({
        code: 'aspect_ratio',
        message: `takes ${formatRatio(min)} to ${formatRatio(max)}`,
      });
    }
  }

  return facts.kind === 'image'
    ? planImage({ facts, rule, limit, reasons, size, mode })
    : planVideo({ facts, rule, limit, platform, postType, reasons, size, mode });
}

function planImage(input: {
  facts: MediaFacts;
  rule: MediaRule;
  limit: number;
  reasons: ConversionReason[];
  size: Size;
  mode: RatioMode | null;
}): MediaPlan {
  const { facts, rule, limit, reasons, mode } = input;
  let { size } = input;

  if (!rule.mimeTypes.includes(facts.mimeType)) {
    reasons.push({
      code: 'format',
      message: rule.mimeTypes.length === 1 ? 'only takes JPEG' : 'does not take this format',
    });
  }
  if (rule.maxPicture) {
    const scale = Math.min(
      1,
      rule.maxPicture.short / Math.min(size.width, size.height),
      rule.maxPicture.long / Math.max(size.width, size.height),
    );
    if (scale < 1) {
      size = { width: Math.floor(size.width * scale), height: Math.floor(size.height * scale) };
      reasons.push({
        code: 'picture_size',
        message: `takes pictures up to ${rule.maxPicture.short}×${rule.maxPicture.long}`,
      });
    }
  }
  if (facts.sizeBytes > limit) {
    reasons.push({ code: 'file_size', message: `takes files up to ${formatBytes(limit)}` });
  }
  if (reasons.length === 0) return original(facts);

  const profile: ImageProfile = {
    kind: 'image',
    mime: 'image/jpeg',
    ...size,
    mode,
    background: '#ffffff',
    maxBytes: limit,
  };
  return {
    action: 'convert',
    reasons,
    profile,
    output: {
      kind: 'image',
      mimeType: profile.mime,
      sizeBytes: Math.min(facts.sizeBytes, limit),
      ...size,
      durationSec: null,
      fit: null,
    },
  };
}

function planVideo(input: {
  facts: MediaFacts;
  rule: MediaRule;
  limit: number;
  platform: PlatformKey;
  postType: PostTypeKey;
  reasons: ConversionReason[];
  size: Size;
  mode: RatioMode | null;
}): MediaPlan {
  const { facts, rule, limit, platform, postType, reasons, mode } = input;
  const stream = rule.stream;
  const duration = facts.durationSec && facts.durationSec > 0 ? facts.durationSec : null;
  const sourceBitrate = duration ? (facts.sizeBytes * 8) / duration : null;
  let { size } = input;
  let encodeVideo = mode !== null;
  let encodeAudio = false;
  let fps: number | null = null;

  if (stream) {
    if (facts.videoCodec && !stream.videoCodecs.includes(facts.videoCodec)) {
      encodeVideo = true;
      reasons.push({ code: 'video_codec', message: `does not take ${facts.videoCodec} video` });
    }
    const channels = stream.maxAudioChannels;
    const sampleRate = stream.maxAudioSampleRate;
    if (
      facts.audioCodec &&
      ((stream.audioCodecs && !stream.audioCodecs.includes(facts.audioCodec)) ||
        (channels && facts.audioChannels && facts.audioChannels > channels) ||
        (sampleRate && facts.audioSampleRate && facts.audioSampleRate > sampleRate))
    ) {
      encodeAudio = true;
      reasons.push({ code: 'audio_format', message: 'needs AAC audio, mono or stereo' });
    }

    let scale = 1;
    if (stream.maxWidth) scale = Math.min(scale, stream.maxWidth / size.width);
    if (stream.side) {
      scale = Math.min(scale, stream.side.max / Math.max(size.width, size.height));
      const shortest = Math.min(size.width, size.height);
      if (shortest < stream.side.min) scale = stream.side.min / shortest;
    }
    if (scale !== 1) {
      encodeVideo = true;
      size = { width: size.width * scale, height: size.height * scale };
      reasons.push({
        code: 'picture_size',
        message: stream.maxWidth
          ? `takes video up to ${stream.maxWidth} pixels wide`
          : `takes video from ${stream.side!.min} to ${stream.side!.max} pixels a side`,
      });
    }
  }

  // A vertical video on Facebook is published as a Reel, which has its own range.
  const reel = postType === 'video' ? PLATFORM_CAPABILITIES[platform].reel : null;
  const vertical = Math.abs(size.width / size.height - STORY_RATIO) <= REEL_TOLERANCE;
  const range = (reel && vertical ? reel.fps : undefined) ?? stream?.fps;
  if (range && facts.fps) {
    if (facts.fps > range.max + FPS_TOLERANCE) fps = range.max;
    if (facts.fps < range.min - FPS_TOLERANCE) fps = 30;
    if (fps) {
      encodeVideo = true;
      reasons.push({
        code: 'frame_rate',
        message: `takes ${range.min} to ${range.max} frames a second`,
      });
    }
  }

  if (stream?.maxBitrate && sourceBitrate && sourceBitrate > stream.maxBitrate * BITRATE_TOLERANCE) {
    encodeVideo = true;
    reasons.push({
      code: 'bitrate',
      message: `takes up to ${Math.round(stream.maxBitrate / 1_000_000)} Mbps`,
    });
  }
  if (facts.sizeBytes > limit) {
    // Without a length there is no bitrate that is sure to fit.
    if (!duration) return blocked(facts);
    encodeVideo = true;
    reasons.push({ code: 'file_size', message: `takes files up to ${formatBytes(limit)}` });
  }

  const containerWrong = !rule.mimeTypes.includes(facts.mimeType);
  if (containerWrong) reasons.push({ code: 'format', message: 'needs an MP4 file' });
  const indexWrong = Boolean(
    stream?.indexFirst && (facts.indexFirst === false || facts.fragmented === true),
  );
  if (indexWrong) {
    reasons.push({ code: 'index_position', message: 'needs the file index at the start' });
  }
  if (reasons.length === 0) return original(facts);

  let videoBitrate: number | null = null;
  if (encodeVideo) {
    size = { width: even(size.width), height: even(size.height) };
    const rate = fps ?? facts.fps ?? 30;
    videoBitrate = qualityBitrate(size, rate, sourceBitrate);
    if (stream?.maxBitrate) videoBitrate = Math.min(videoBitrate, stream.maxBitrate * 0.8);
    if (duration && Number.isFinite(limit)) {
      const room = (limit * 8 * 0.9) / duration - AUDIO_BITRATE;
      if (room < size.width * size.height * rate * MIN_BITS_PER_PIXEL) return blocked(facts);
      videoBitrate = Math.min(videoBitrate, room);
    }
    videoBitrate = Math.round(videoBitrate / 1000) * 1000;
  }

  const operation =
    encodeVideo || encodeAudio
      ? 'transcode'
      : containerWrong || facts.fragmented
        ? 'remux'
        : 'index';
  const profile: VideoProfile = {
    kind: 'video',
    mime:
      operation === 'index' && facts.mimeType === 'video/quicktime'
        ? 'video/quicktime'
        : 'video/mp4',
    operation,
    video: encodeVideo ? 'h264' : 'copy',
    audio: encodeAudio ? 'aac' : 'copy',
    width: size.width,
    height: size.height,
    mode,
    fps,
    videoBitrate,
    maxBytes: limit,
  };
  return {
    action: 'convert',
    reasons,
    profile,
    output: {
      ...facts,
      mimeType: profile.mime,
      sizeBytes:
        videoBitrate && duration
          ? Math.round(((videoBitrate + AUDIO_BITRATE) * duration) / 8)
          : Math.min(facts.sizeBytes, limit),
      width: profile.width,
      height: profile.height,
      fit: null,
      videoCodec: encodeVideo ? 'h264' : facts.videoCodec,
      audioCodec: encodeAudio ? 'aac' : facts.audioCodec,
      audioChannels: encodeAudio ? 2 : facts.audioChannels,
      audioSampleRate: encodeAudio ? 48_000 : facts.audioSampleRate,
      fps: fps ?? facts.fps,
      indexFirst: true,
      fragmented: false,
    },
  };
}

/**
 * The identity of a conversion: everything that changes the output. The platform
 * is not part of it, so destinations that need the same file share it. The size
 * limit is not either — the strictest one of those destinations applies.
 */
export function profileKey(profile: OutputProfile): string {
  const shape = `${profile.width}x${profile.height}-${profile.mode ?? 'keep'}`;
  if (profile.kind === 'image') {
    return `v2-jpeg-${shape}-${profile.background.replace('#', '')}`;
  }
  return [
    'v2',
    profile.mime === 'video/mp4' ? 'mp4' : 'mov',
    profile.operation,
    profile.video,
    profile.audio,
    shape,
    `${profile.fps ?? 'keep'}fps`,
    `${Math.round((profile.videoBitrate ?? 0) / 1000)}k`,
  ].join('-');
}

// ── One post, several destinations ──────────────────────────────────────────

export interface PlanDestination {
  /** The social account. */
  id: string;
  platform: PlatformKey;
}

/** One file to upload: an original, or one conversion of it. */
export interface PlannedOutput {
  key: string;
  /** Which of the post's files it comes from. */
  sourceIndex: number;
  /** Null for the original. */
  profile: OutputProfile | null;
  destinations: PlanDestination[];
  /** What each destination asked for, without repeats. */
  reasons: { platform: PlatformKey; reason: ConversionReason }[];
}

export interface PublishPlan {
  outputs: PlannedOutput[];
  /** Destination → the output for each of the post's files, in order. */
  assignments: Record<string, string[]>;
  blocked: { destination: PlanDestination; sourceIndex: number }[];
}

/**
 * The fewest files that satisfy every destination of one post.
 *
 * Destinations that need the same conversion share one. A destination that needs
 * some conversion also takes another destination's output when that output already
 * satisfies it at the same picture size, so nobody gets a smaller picture just to
 * save a file. And when one destination needs the index moved, which changes nothing
 * that can be seen or heard, everyone gets that file instead of a second upload of the
 * same video.
 */
export function planPublish(input: {
  media: MediaFacts[];
  destinations: PlanDestination[];
  postType: PostTypeKey;
  uploadLimitBytes?: number | null;
}): PublishPlan {
  const { media, destinations, postType, uploadLimitBytes } = input;
  const outputs = new Map<string, PlannedOutput>();
  const assignments: Record<string, string[]> = {};
  const blockedFiles: PublishPlan['blocked'] = [];
  for (const destination of destinations) assignments[destination.id] = [];

  media.forEach((facts, sourceIndex) => {
    const plans = destinations.map((destination) => ({
      destination,
      plan: planMedia({ facts, platform: destination.platform, postType, uploadLimitBytes }),
    }));
    const satisfies = (candidate: MediaPlan, entry: (typeof plans)[number]): boolean => {
      const made = candidate.profile!;
      const wanted = entry.plan.profile;
      if (entry.plan.action === 'blocked') return false;
      if (candidate === entry.plan) return true;
      if (wanted) {
        if (made.width !== wanted.width || made.height !== wanted.height) return false;
        if (made.mode !== wanted.mode) return false;
      } else if (made.kind !== 'video' || made.operation !== 'index') {
        return false;
      }
      const { platform } = entry.destination;
      return (
        planMedia({ facts: candidate.output, platform, postType, uploadLimitBytes }).action ===
        'original'
      );
    };
    // The conversion most destinations can use comes first.
    const conversions = plans
      .filter((entry) => entry.plan.profile !== null)
      .map(({ plan }) => ({
        plan,
        uses: plans.filter((entry) => satisfies(plan, entry)).length,
      }))
      .sort((left, right) => right.uses - left.uses)
      .map(({ plan }) => plan);

    for (const { destination, plan } of plans) {
      if (plan.action === 'blocked') {
        blockedFiles.push({ destination, sourceIndex });
        continue;
      }
      const profile =
        conversions.find((candidate) => satisfies(candidate, { destination, plan }))?.profile ??
        null;

      const key = `${sourceIndex}:${profile ? profileKey(profile) : 'original'}`;
      const existing = outputs.get(key);
      const output: PlannedOutput = existing ?? {
        key,
        sourceIndex,
        profile,
        destinations: [],
        reasons: [],
      };
      if (profile) {
        const maxBytes = Math.min(
          output.profile?.maxBytes ?? Infinity,
          profile.maxBytes,
          plan.profile?.maxBytes ?? Infinity,
        );
        output.profile = { ...profile, maxBytes };
      }
      output.destinations.push(destination);
      for (const reason of plan.reasons) {
        const known = output.reasons.some(
          (entry) => entry.platform === destination.platform && entry.reason.code === reason.code,
        );
        if (!known) output.reasons.push({ platform: destination.platform, reason });
      }
      outputs.set(key, output);
      assignments[destination.id]!.push(key);
    }
  });

  return { outputs: [...outputs.values()], assignments, blocked: blockedFiles };
}

// ── Who can do the conversion ───────────────────────────────────────────────

/** What this browser can do, measured before anything is attempted. */
export interface LocalCapabilities {
  worker: boolean;
  /** Codecs, by ffprobe name, that the browser can decode. */
  decodeVideo: string[];
  encodeH264: boolean;
  /** Natively, or with the optional encoder that is loaded on demand. */
  encodeAac: boolean;
}

/** The limits of the exceptional server-side conversion. */
export interface ServerRenderLimits {
  maxBytes: number;
  maxDurationSec: number;
  /** Longest side of the source, in pixels. */
  maxEdge: number;
}

export type Support = { supported: true } | { supported: false; reason: string };

const yes: Support = { supported: true };
const no = (reason: string): Support => ({ supported: false, reason });

/** Whether this browser can produce `profile` from a file with these facts. */
export function localSupport(
  profile: OutputProfile,
  facts: MediaFacts,
  capabilities: LocalCapabilities,
): Support {
  // An image the browser could show can be drawn; that was settled on selection.
  if (profile.kind === 'image') return yes;
  if (!capabilities.worker) return no('This browser cannot process video in the background.');
  if (profile.video === 'h264') {
    if (!capabilities.encodeH264) return no('This browser cannot create H.264 video.');
    if (facts.videoCodec && !capabilities.decodeVideo.includes(facts.videoCodec)) {
      return no(`This browser cannot read ${facts.videoCodec} video.`);
    }
  }
  if (profile.audio === 'aac' && !capabilities.encodeAac) {
    return no('This browser cannot create AAC audio.');
  }
  return yes;
}

/** Whether the server may convert this file without risking the whole API. */
export function serverSupport(
  profile: OutputProfile,
  facts: MediaFacts,
  limits: ServerRenderLimits,
): Support {
  // Copying streams and re-encoding one picture are cheap at any length.
  if (profile.kind === 'image' || profile.video === 'copy') return yes;
  if (facts.sizeBytes > limits.maxBytes) {
    return no(`Kinsopa’s server converts videos up to ${formatBytes(limits.maxBytes)}.`);
  }
  if (facts.durationSec && facts.durationSec > limits.maxDurationSec) {
    return no(
      `Kinsopa’s server converts videos up to ${Math.round(limits.maxDurationSec / 60)} minutes long.`,
    );
  }
  if (Math.max(facts.width ?? 0, facts.height ?? 0) > limits.maxEdge) {
    return no(`Kinsopa’s server converts videos up to ${limits.maxEdge} pixels on the long side.`);
  }
  return yes;
}
