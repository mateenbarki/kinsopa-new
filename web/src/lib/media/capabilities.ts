/**
 * What this browser can convert, asked before anything is attempted.
 *
 * These are quick questions to WebCodecs itself, so no conversion code is loaded to
 * find out that it would not help.
 */
import type { LocalCapabilities, MediaFacts, VideoProfile } from '@kinsopa/shared';

/** One representative configuration per codec: 8-bit, up to 4K where levels exist. */
const DECODER_CODECS: Record<string, string> = {
  h264: 'avc1.640033',
  hevc: 'hvc1.1.6.L153.B0',
  vp8: 'vp8',
  vp9: 'vp09.00.51.08',
  av1: 'av01.0.12M.08',
};

/** Codecs a browser without them can still read, with a decoder that is loaded on demand. */
const OPTIONAL_DECODERS = new Set(['hevc', 'prores']);

/** H.264 profiles, best first, at a level that covers 4K: High, Main, Constrained Baseline. */
const H264_PROFILES = ['avc1.640033', 'avc1.4d0033', 'avc1.42e033'];

export async function canDecodeNatively(codec: string): Promise<boolean> {
  const name = DECODER_CODECS[codec];
  if (!name || typeof VideoDecoder === 'undefined') return false;
  try {
    return (await VideoDecoder.isConfigSupported({ codec: name })).supported === true;
  } catch {
    return false;
  }
}

/** The H.264 profile this browser can encode these frames with, or null. */
export async function h264Encoder(
  profile: VideoProfile,
): Promise<{ codec: string; fallback: boolean } | null> {
  if (typeof VideoEncoder === 'undefined') return null;
  for (const codec of H264_PROFILES) {
    try {
      const { supported } = await VideoEncoder.isConfigSupported({
        codec,
        width: profile.width,
        height: profile.height,
        bitrate: profile.videoBitrate ?? 5_000_000,
        framerate: profile.fps ?? 30,
      });
      if (supported) return { codec, fallback: codec !== H264_PROFILES[0] };
    } catch {
      // This browser does not even know the profile.
    }
  }
  return null;
}

export async function detectCapabilities(
  profile: VideoProfile,
  facts: MediaFacts,
): Promise<LocalCapabilities> {
  const source = facts.videoCodec ?? '';
  const wasm = typeof WebAssembly !== 'undefined';
  const [native, encoder] = await Promise.all([canDecodeNatively(source), h264Encoder(profile)]);
  const decodes = native || (wasm && OPTIONAL_DECODERS.has(source));
  return {
    worker: typeof Worker !== 'undefined',
    decodeVideo: decodes ? [source] : [],
    encodeH264: encoder !== null,
    // The optional encoder covers browsers without a native one. It is WebAssembly,
    // and the sound still has to be decoded by the browser first.
    encodeAac: wasm && typeof AudioDecoder !== 'undefined',
  };
}
