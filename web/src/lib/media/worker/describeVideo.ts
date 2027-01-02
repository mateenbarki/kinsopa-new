/**
 * What is in a video, read by Mediabunny from the file's own index. Nothing is decoded.
 *
 * The API reads the same file again after the upload, with the header reader the two
 * share. Where that reader states a frame rate or a size, its value is used here as well,
 * so that both sides come to the same plan.
 */
import { BlobSource, Input } from 'mediabunny';
import { readVideoHeader, type MediaFacts } from '@kinsopa/shared';
import { blobReader } from '../files';
import { INPUT_FORMATS } from './formats';

/** Mediabunny's codec names, where they differ from the planner's. */
function nameOf(codec: string | null): string | null {
  if (codec === 'avc') return 'h264';
  return codec?.startsWith('pcm-') ? 'pcm' : codec;
}

/** Packets looked at to measure the frame rate. */
const RATE_SAMPLE = 120;

export async function describeVideo(file: File): Promise<MediaFacts> {
  using input = new Input({ source: new BlobSource(file), formats: INPUT_FORMATS });
  const format = await input.getFormat().catch(() => null);
  // The first of each, as in the header reader and the conversion.
  const [video] = format ? await input.getVideoTracks() : [];
  if (!format || !video) {
    throw new Error('This is not a video we can read. Use MP4, MOV, WebM, MKV or MPEG-TS.');
  }
  const audioTracks = await input.getAudioTracks();
  const [audio] = audioTracks;
  const header = await readVideoHeader(blobReader(file), file.size);

  const measuredRate = async () => {
    const { averagePacketRate } = await video.computePacketStats(RATE_SAMPLE);
    return averagePacketRate > 0 ? averagePacketRate : null;
  };
  // Recordings often do not state their length, and a transport stream starts at any time.
  const measuredLength = async () => {
    const length = (await input.computeDuration()) - Math.max(0, await input.getFirstTimestamp());
    return length > 0 ? length : null;
  };
  return {
    kind: 'video',
    mimeType: format.mimeType.toLowerCase(),
    sizeBytes: file.size,
    width: header?.width ?? (await video.getDisplayWidth()),
    height: header?.height ?? (await video.getDisplayHeight()),
    rotation: await video.getRotation(),
    durationSec: (await input.getDurationFromMetadata()) || (await measuredLength()),
    videoCodec: nameOf(await video.getCodec()) ?? header?.videoCodec ?? null,
    audioCodec: audio ? (nameOf(await audio.getCodec()) ?? header?.audioCodec ?? null) : null,
    audioTracks: audioTracks.length,
    audioChannels: audio ? await audio.getNumberOfChannels() : null,
    audioSampleRate: audio ? await audio.getSampleRate() : null,
    fps: header?.fps ?? (await measuredRate()),
    indexFirst: header?.moovFirst ?? null,
    fragmented: header?.fragmented ?? false,
  };
}
