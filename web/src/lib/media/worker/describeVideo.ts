/**
 * What is in a video whose container the page's own header reader does not know, such as
 * the MPEG transport streams of camcorders. Reads the file's index, not its pictures.
 */
import { BlobSource, Input } from 'mediabunny';
import type { MediaFacts } from '@kinsopa/shared';
import { INPUT_FORMATS } from './formats';

/** Mediabunny's codec names, where they differ from ffprobe's. */
const CODEC_NAMES: Record<string, string> = { avc: 'h264', 'ac3': 'ac3', 'eac3': 'eac3' };
const nameOf = (codec: string | null): string | null => (codec ? (CODEC_NAMES[codec] ?? codec) : null);

/** Packets looked at to measure the frame rate. */
const RATE_SAMPLE = 120;

export async function describeVideo(file: File): Promise<MediaFacts> {
  using input = new Input({ source: new BlobSource(file), formats: INPUT_FORMATS });
  const format = await input.getFormat().catch(() => null);
  const video = format && (await input.getPrimaryVideoTrack());
  if (!video) throw new Error('This is not a video we can read. Use MP4, MOV, WebM, MKV or MPEG-TS.');
  const audio = await input.getPrimaryAudioTrack();
  const [width, height, duration, stats] = await Promise.all([
    video.getDisplayWidth(),
    video.getDisplayHeight(),
    input.computeDuration(),
    video.computePacketStats(RATE_SAMPLE),
  ]);
  return {
    kind: 'video',
    mimeType: format.mimeType.toLowerCase() === 'video/mp2t' ? 'video/mp2t' : format.mimeType,
    sizeBytes: file.size,
    width,
    height,
    durationSec: duration > 0 ? duration : null,
    videoCodec: nameOf(await video.getCodec()),
    audioCodec: audio ? nameOf(await audio.getCodec()) : null,
    audioChannels: audio ? await audio.getNumberOfChannels() : null,
    audioSampleRate: audio ? await audio.getSampleRate() : null,
    fps: stats.averagePacketRate > 0 ? stats.averagePacketRate : null,
    indexFirst: null,
    fragmented: false,
  };
}
