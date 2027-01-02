/**
 * Video conversion with Mediabunny and WebCodecs.
 *
 * This module, and the library with it, is only loaded for a video that really has
 * to be converted. Streams the profile does not mark for encoding are copied as they
 * are, and the output goes to a temporary file on disk rather than into memory.
 */
import {
  BlobSource,
  BufferTarget,
  Conversion,
  Input,
  Mp4OutputFormat,
  Output,
  Quality,
  StreamTarget,
  canEncodeAudio,
  type ConversionOptions,
  type StreamTargetChunk,
  type VideoSample,
} from 'mediabunny';
import { readVideoHeader, type MediaFacts, type VideoProfile } from '@kinsopa/shared';
import { h264Encoder } from '../capabilities';
import { blobReader } from '../files';
import { temporaryDirectory } from '../tempFiles';
import { loadDecoders } from './decoders';
import { INPUT_FORMATS } from './formats';
import { UnsupportedConversionError } from './messages';
import { moveIndexFirst } from './moveIndex';

/** Without a temporary file the result is held in memory, so it has to be small. */
const MAX_MEMORY_BYTES = 150 * 1024 * 1024;
const WRITE_CHUNK_BYTES = 4 * 1024 * 1024;

/** Only workers have this method, and the page's type library leaves it out. */
interface WorkerFileHandle extends FileSystemFileHandle {
  createSyncAccessHandle(): Promise<{
    write: (data: Uint8Array<ArrayBuffer>, options: { at: number }) => number;
    flush: () => void;
    close: () => void;
  }>;
}

interface Destination {
  target: StreamTarget | BufferTarget;
  result: () => Promise<Blob>;
}

async function temporaryFile(name: string): Promise<Destination | null> {
  try {
    const handle = await (await temporaryDirectory()).getFileHandle(name, { create: true });
    const access = await (handle as WorkerFileHandle).createSyncAccessHandle();
    const writable = new WritableStream<StreamTargetChunk>({
      write: ({ data, position }) => {
        access.write(data, { at: position });
      },
      close: () => {
        access.flush();
        access.close();
      },
      abort: () => access.close(),
    });
    return {
      target: new StreamTarget(writable, { chunked: true, chunkSize: WRITE_CHUNK_BYTES }),
      result: () => handle.getFile(),
    };
  } catch {
    // Private windows and older browsers have no private file system.
    return null;
  }
}

function memory(sizeBytes: number): Destination {
  if (sizeBytes > MAX_MEMORY_BYTES) {
    throw new UnsupportedConversionError('This browser has no room to convert a video this large.');
  }
  const target = new BufferTarget();
  return {
    target,
    result: async () => new Blob([target.buffer!], { type: 'video/mp4' }),
  };
}

async function enableAac(channels: number): Promise<void> {
  if (await canEncodeAudio('aac', { numberOfChannels: channels, sampleRate: 48_000 })) return;
  const { registerAacEncoder } = await import('@mediabunny/aac-encoder');
  registerAacEncoder();
}

/**
 * Draws a frame in ordinary colour. H.264 as platforms take it has no HDR, and an encoder
 * that is handed an HDR frame as it is washes it out or labels it wrongly. Drawing it lets
 * the browser map its brightness instead.
 */
function inStandardRange({ width, height }: VideoProfile) {
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext('2d', { alpha: false, colorSpace: 'srgb' })!;
  return (sample: VideoSample) => {
    sample.draw(context, 0, 0, width, height);
    return canvas;
  };
}

async function optionsFor(profile: VideoProfile, sourceChannels: number | null) {
  const encoder = profile.video === 'h264' ? await h264Encoder(profile) : null;
  const video: ConversionOptions['video'] = async (track, position) => {
    // Cover art and second angles are not what the user is posting.
    if (position > 1) return { discard: true };
    if (profile.video === 'copy') return {};
    return {
      codec: 'avc',
      width: profile.width,
      height: profile.height,
      fit: profile.mode === 'crop' ? 'cover' : profile.mode === 'pad' ? 'contain' : 'fill',
      quality: new Quality({ bitrate: profile.videoBitrate ?? 5_000_000 }),
      forceTranscode: true,
      // Players that ignore rotation metadata would show the video sideways.
      allowTransformationMetadata: false,
      ...(profile.fps ? { frameRate: profile.fps } : {}),
      // The library's own choice of H.264 profile, unless this browser lacks that one.
      ...(encoder?.fallback ? { fullCodecString: encoder.codec } : {}),
      ...((await track.hasHighDynamicRange()) ? { process: inStandardRange(profile) } : {}),
    };
  };
  const channels = Math.min(sourceChannels ?? 2, 2);
  const audio: ConversionOptions['audio'] = (_track, position) => {
    if (position > 1) return { discard: true };
    if (profile.audio === 'copy') return {};
    return {
      codec: 'aac',
      numberOfChannels: channels,
      sampleRate: 48_000,
      quality: new Quality({ bitrate: 160_000 }),
      forceTranscode: true,
    };
  };
  return { video, audio, channels };
}

export async function convertVideo(input: {
  file: File;
  facts: MediaFacts;
  profile: VideoProfile;
  tempName: string;
  onProgress: (value: number) => void;
}): Promise<Blob> {
  const { file, facts, profile } = input;
  await loadDecoders(facts, profile);
  const source = new Input({
    source: new BlobSource(file),
    formats: INPUT_FORMATS,
  });
  const destination = (await temporaryFile(input.tempName)) ?? memory(file.size);
  const { video, audio, channels } = await optionsFor(profile, facts.audioChannels ?? null);
  if (profile.audio === 'aac') await enableAac(channels);

  // Writing the index last keeps memory flat; it is moved to the front afterwards.
  const output = new Output({
    format: new Mp4OutputFormat({ fastStart: false }),
    target: destination.target,
  });
  const conversion = await Conversion.init({
    input: source,
    output,
    video,
    audio,
    showWarnings: false,
  });
  const lost = conversion.discardedTracks.filter(
    ({ reason }) => reason !== 'discarded_by_user',
  );
  if (!conversion.isValid || lost.length > 0) {
    await output.cancel();
    const [track] = lost;
    throw new UnsupportedConversionError(
      track
        ? `This browser cannot read or write its ${track.track.type} (${track.reason.replaceAll('_', ' ')}).`
        : 'This browser found nothing in it that it can convert.',
    );
  }
  conversion.onProgress = input.onProgress;
  await conversion.execute();

  const result = await moveIndexFirst(await destination.result(), profile.mime);
  await verify(result, profile);
  return result;
}

/** A conversion that reports success is still checked before it is uploaded. */
async function verify(result: Blob, profile: VideoProfile): Promise<void> {
  const header = await readVideoHeader(blobReader(result), result.size);
  const right =
    header &&
    header.width === profile.width &&
    header.height === profile.height &&
    header.moovFirst &&
    (profile.video === 'copy' || header.videoCodec === 'h264') &&
    (profile.audio === 'copy' || !header.audioCodec || header.audioCodec === 'aac');
  if (!right) throw new Error('The converted video did not come out as expected.');
  if (result.size > profile.maxBytes) {
    throw new Error('The converted video is still larger than the platform allows.');
  }
}
