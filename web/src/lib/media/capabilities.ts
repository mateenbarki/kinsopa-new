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

async function canDecode(codec: string): Promise<boolean> {
  const name = DECODER_CODECS[codec];
  if (!name || typeof VideoDecoder === 'undefined') return false;
  try {
    return (await VideoDecoder.isConfigSupported({ codec: name })).supported === true;
  } catch {
    return false;
  }
}

async function canEncodeH264(profile: VideoProfile): Promise<boolean> {
  if (typeof VideoEncoder === 'undefined') return false;
  try {
    const { supported } = await VideoEncoder.isConfigSupported({
      codec: 'avc1.640033',
      width: profile.width,
      height: profile.height,
      bitrate: profile.videoBitrate ?? 5_000_000,
      framerate: profile.fps ?? 30,
    });
    return supported === true;
  } catch {
    return false;
  }
}

export async function detectCapabilities(
  profile: VideoProfile,
  facts: MediaFacts,
): Promise<LocalCapabilities> {
  const source = facts.videoCodec ?? '';
  const [decodes, encodeH264] = await Promise.all([canDecode(source), canEncodeH264(profile)]);
  return {
    worker: typeof Worker !== 'undefined',
    decodeVideo: decodes ? [source] : [],
    encodeH264,
    // The optional encoder covers browsers without a native one. It is WebAssembly,
    // and the sound still has to be decoded by the browser first.
    encodeAac: typeof WebAssembly !== 'undefined' && typeof AudioDecoder !== 'undefined',
  };
}
