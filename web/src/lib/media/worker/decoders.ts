/**
 * Decoders for streams this browser cannot read itself. Each is a WebAssembly module of
 * its own, loaded only for a file that has such a stream and has to be encoded again. A
 * stream that is copied as it is needs no decoder.
 */
import type { MediaFacts, VideoProfile } from '@kinsopa/shared';
import { canDecodeNatively } from '../capabilities';

export async function loadDecoders(facts: MediaFacts, profile: VideoProfile): Promise<void> {
  if (profile.video === 'h264') {
    if (facts.videoCodec === 'prores') {
      const { registerProresDecoder } = await import('@mediabunny/prores');
      registerProresDecoder();
    }
    if (facts.videoCodec === 'hevc' && !(await canDecodeNatively('hevc'))) {
      const { registerHevcDecoder } = await import('@hevcjs/mediabunny-plugin');
      await registerHevcDecoder();
    }
  }
  if (profile.audio === 'aac' && (facts.audioCodec === 'ac3' || facts.audioCodec === 'eac3')) {
    const { registerAc3Decoder } = await import('@mediabunny/ac3');
    registerAc3Decoder();
  }
}
