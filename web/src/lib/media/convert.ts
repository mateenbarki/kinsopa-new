import type { MediaFacts, OutputProfile } from '@kinsopa/shared';
import { removeLeftoverTempFiles, removeTempFile, tempFileName } from './tempFiles';
import { drawImage } from './worker/drawImage';
import { UnsupportedConversionError } from './worker/messages';
import { runInWorker } from './worker/run';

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

/** The same drawing on the page, for browsers whose workers have no canvas. */
function drawOnPage(input: ConvertInput): Promise<Blob> {
  const { profile } = input;
  if (profile.kind !== 'image') throw new UnsupportedConversionError('Only pictures can be drawn.');
  return drawImage(input.file, input.facts.mimeType, profile, (width, height) => {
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

/** Converts one file in a worker. Aborting stops it and removes its temporary file. */
export async function convertFile(input: ConvertInput): Promise<ConvertedFile> {
  const { file, facts, profile, signal, onProgress } = input;
  const tempName = tempFileName();
  const usesTempFile = profile.kind === 'video' && profile.operation !== 'index';
  const dispose = () => (usesTempFile ? removeTempFile(tempName) : Promise.resolve());
  if (usesTempFile) await removeLeftoverTempFiles();

  try {
    const request = { task: 'convert' as const, file, facts, profile, tempName };
    const result = await runInWorker(request, { signal, onProgress });
    if (result.type !== 'done') throw new Error('The conversion gave no file.');
    return { blob: result.blob, dispose };
  } catch (error) {
    await dispose();
    if (profile.kind === 'image' && error instanceof UnsupportedConversionError) {
      return { blob: await drawOnPage(input), dispose };
    }
    throw error;
  }
}
