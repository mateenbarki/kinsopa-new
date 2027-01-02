/**
 * Videos are inspected and everything is converted here, off the page's thread. One worker does one thing and is
 * then thrown away, which also is how a conversion is cancelled.
 *
 * Whatever only some files need is imported at the moment one of them does.
 */
import type { ImageProfile } from '@kinsopa/shared';
import { drawImage, type Surface } from './drawImage';
import {
  UnsupportedConversionError,
  type WorkerRequest,
  type WorkerResponse,
  type WorkerResult,
} from './messages';
import { moveIndexFirst } from './moveIndex';

/** Large enough for the composer's preview, which is all it is for. */
const PREVIEW_EDGE = 1280;

const send = (message: WorkerResponse) => self.postMessage(message);

function requireCanvas(): void {
  if (typeof OffscreenCanvas !== 'undefined') return;
  throw new UnsupportedConversionError('This browser cannot convert pictures in the background.');
}

function offscreen(width: number, height: number): Surface {
  const canvas = new OffscreenCanvas(width, height);
  return {
    context: canvas.getContext('2d')!,
    toJpeg: (quality) => canvas.convertToBlob({ type: 'image/jpeg', quality }),
  };
}

async function picture(file: File): Promise<WorkerResult> {
  requireCanvas();
  const { decodeHeic } = await import('./heic');
  const bitmap = await decodeHeic(file);
  const { width, height } = bitmap;
  const scale = Math.min(1, PREVIEW_EDGE / Math.max(width, height));
  const profile: ImageProfile = {
    kind: 'image',
    mime: 'image/jpeg',
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
    mode: null,
    background: '#ffffff',
    maxBytes: Infinity,
  };
  return { type: 'picture', width, height, preview: await drawImage(bitmap, '', profile, offscreen) };
}

async function perform(request: WorkerRequest): Promise<WorkerResult> {
  const { file } = request;
  if (request.task === 'picture') return picture(file);
  if (request.task === 'video') {
    const { describeVideo } = await import('./describeVideo');
    return { type: 'video', facts: await describeVideo(file) };
  }

  const { profile, facts } = request;
  if (profile.kind === 'image') {
    requireCanvas();
    return { type: 'done', blob: await drawImage(file, facts.mimeType, profile, offscreen) };
  }
  if (profile.operation === 'index') {
    return { type: 'done', blob: await moveIndexFirst(file, profile.mime) };
  }
  const { convertVideo } = await import('./convertVideo');
  const blob = await convertVideo({
    file,
    facts,
    profile,
    tempName: request.tempName,
    onProgress: (value) => send({ type: 'progress', value }),
  });
  return { type: 'done', blob };
}

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  perform(event.data).then(send, (error: unknown) =>
    send({
      type: 'error',
      unsupported: error instanceof UnsupportedConversionError,
      message: error instanceof Error ? error.message : 'This file could not be converted.',
    }),
  );
};
