/**
 * All conversion happens here, off the page's thread. One worker does one file and
 * is then thrown away, which also is how a conversion is cancelled.
 */
import { drawImage } from './drawImage';
import { UnsupportedConversionError, type ConvertRequest, type ConvertResponse } from './messages';
import { moveIndexFirst } from './moveIndex';

const send = (message: ConvertResponse) => self.postMessage(message);

async function convert({ file, facts, profile, tempName }: ConvertRequest): Promise<Blob> {
  if (profile.kind === 'image') {
    if (typeof OffscreenCanvas === 'undefined') {
      throw new UnsupportedConversionError('This browser cannot convert pictures in the background.');
    }
    return drawImage(file, profile, (width, height) => {
      const canvas = new OffscreenCanvas(width, height);
      return {
        context: canvas.getContext('2d')!,
        toJpeg: (quality) => canvas.convertToBlob({ type: 'image/jpeg', quality }),
      };
    });
  }
  if (profile.operation === 'index') return moveIndexFirst(file, profile.mime);

  const { convertVideo } = await import('./convertVideo');
  return convertVideo({
    file,
    profile,
    audioChannels: facts.audioChannels ?? null,
    tempName,
    onProgress: (value) => send({ type: 'progress', value }),
  });
}

self.onmessage = (event: MessageEvent<ConvertRequest>) => {
  convert(event.data).then(
    (blob) => send({ type: 'done', blob }),
    (error: unknown) =>
      send({
        type: 'error',
        unsupported: error instanceof UnsupportedConversionError,
        message: error instanceof Error ? error.message : 'This file could not be converted.',
      }),
  );
};
