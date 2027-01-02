import type { MediaFacts, OutputProfile } from '@kinsopa/shared';
import { removeLeftoverTempFiles, removeTempFile, tempFileName } from './tempFiles';
import { drawImage } from './worker/drawImage';
import { UnsupportedConversionError, type ConvertRequest, type ConvertResponse } from './worker/messages';

export { UnsupportedConversionError };

export interface ConvertInput {
  file: File;
  facts: MediaFacts;
  profile: OutputProfile;
  signal: AbortSignal;
  /** 0–1, or null while there is nothing to measure. */
  onProgress: (value: number | null) => void;
}

export interface ConvertedFile {
  blob: Blob;
  /** Frees the temporary file. The blob cannot be read afterwards. */
  dispose: () => Promise<void>;
}

const aborted = () => new DOMException('The conversion was cancelled.', 'AbortError');

/** The same drawing on the page, for browsers whose workers have no canvas. */
function drawOnPage(input: ConvertInput): Promise<Blob> {
  const { profile } = input;
  if (profile.kind !== 'image') throw new UnsupportedConversionError('Only pictures can be drawn.');
  return drawImage(input.file, profile, (width, height) => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return {
      context: canvas.getContext('2d')!,
      toJpeg: (quality) =>
        new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality)),
    };
  });
}

/**
 * Converts one file in a worker of its own. Aborting stops the worker, which frees
 * its memory, decoders and encoders at once, and removes its temporary file.
 */
export async function convertFile(input: ConvertInput): Promise<ConvertedFile> {
  const { file, facts, profile, signal } = input;
  if (signal.aborted) throw aborted();
  const tempName = tempFileName();
  const usesTempFile = profile.kind === 'video' && profile.operation !== 'index';
  const dispose = () => (usesTempFile ? removeTempFile(tempName) : Promise.resolve());
  if (usesTempFile) await removeLeftoverTempFiles();

  const worker = new Worker(new URL('./worker/convert.worker.ts', import.meta.url), {
    type: 'module',
    name: 'kinsopa-convert',
  });
  let onAbort = () => {};
  try {
    const blob = await new Promise<Blob>((resolve, reject) => {
      onAbort = () => reject(aborted());
      signal.addEventListener('abort', onAbort, { once: true });
      worker.onmessage = ({ data }: MessageEvent<ConvertResponse>) => {
        if (data.type === 'progress') input.onProgress(data.value);
        if (data.type === 'done') resolve(data.blob);
        if (data.type === 'error') {
          reject(
            data.unsupported ? new UnsupportedConversionError(data.message) : new Error(data.message),
          );
        }
      };
      // The worker itself did not start, or the browser stopped it for lack of memory.
      worker.onerror = () =>
        reject(new UnsupportedConversionError('This browser could not run the conversion.'));
      worker.postMessage({ file, facts, profile, tempName } satisfies ConvertRequest);
    });
    return { blob, dispose };
  } catch (error) {
    worker.terminate();
    await dispose();
    if (profile.kind === 'image' && error instanceof UnsupportedConversionError) {
      return { blob: await drawOnPage(input), dispose };
    }
    throw error;
  } finally {
    signal.removeEventListener('abort', onAbort);
    worker.terminate();
  }
}
