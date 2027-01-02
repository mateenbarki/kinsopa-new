import { UnsupportedConversionError, type WorkerRequest, type WorkerResult } from './messages';
import type { WorkerResponse } from './messages';

const aborted = () => new DOMException('The conversion was cancelled.', 'AbortError');

/**
 * One piece of work in a worker of its own. However it ends, the worker is stopped, which
 * frees its memory, decoders and encoders at once. Aborting does the same.
 */
export async function runInWorker(
  request: WorkerRequest,
  options: { signal?: AbortSignal; onProgress?: (value: number | null) => void } = {},
): Promise<WorkerResult> {
  const { signal, onProgress } = options;
  if (signal?.aborted) throw aborted();
  const worker = new Worker(new URL('./convert.worker.ts', import.meta.url), {
    type: 'module',
    name: 'kinsopa-convert',
  });
  let onAbort = () => {};
  try {
    return await new Promise<WorkerResult>((resolve, reject) => {
      onAbort = () => reject(aborted());
      signal?.addEventListener('abort', onAbort, { once: true });
      worker.onmessage = ({ data }: MessageEvent<WorkerResponse>) => {
        if (data.type === 'progress') onProgress?.(data.value);
        else if (data.type !== 'error') resolve(data);
        else {
          reject(
            data.unsupported ? new UnsupportedConversionError(data.message) : new Error(data.message),
          );
        }
      };
      // The worker itself did not start, or the browser stopped it for lack of memory.
      worker.onerror = () =>
        reject(new UnsupportedConversionError('This browser could not run the conversion.'));
      worker.postMessage(request);
    });
  } finally {
    signal?.removeEventListener('abort', onAbort);
    worker.terminate();
  }
}
