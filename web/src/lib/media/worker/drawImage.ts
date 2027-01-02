/**
 * One picture, redrawn as the JPEG a platform needs.
 *
 * The browser's own decoder and encoder do the work, with a decoder of our own only for
 * HEIC in a browser that has none. `createSurface` is the only difference between a worker and the page, for browsers without OffscreenCanvas.
 */
import type { ImageProfile } from '@kinsopa/shared';
import { UnsupportedConversionError } from './messages';

export interface Surface {
  context: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;
  toJpeg: (quality: number) => Promise<Blob | null>;
}

/** The first quality whose file fits the platform's limit is used. */
const QUALITY_STEPS = [0.95, 0.9, 0.82, 0.72, 0.6];

/** Where the source goes in the frame, in output pixels. */
export function placeImage(
  source: { width: number; height: number },
  profile: Pick<ImageProfile, 'width' | 'height' | 'mode'>,
): { x: number; y: number; width: number; height: number } {
  const { width, height, mode } = profile;
  if (mode === null) return { x: 0, y: 0, width, height };
  const fit = mode === 'crop' ? Math.max : Math.min;
  const scale = fit(width / source.width, height / source.height);
  const drawn = { width: source.width * scale, height: source.height * scale };
  return { x: (width - drawn.width) / 2, y: (height - drawn.height) / 2, ...drawn };
}

/** Opens a picture upright: sideways phone photos are turned by the decoder. */
async function openPicture(file: Blob, mimeType: string): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch (error) {
    if (!isHeic(mimeType)) throw error;
    const { decodeHeic } = await import('./heic');
    return decodeHeic(file);
  }
}

export const isHeic = (mimeType: string): boolean =>
  mimeType === 'image/heic' || mimeType === 'image/heif';

/** Draws a file, or a picture that is already open, which is closed afterwards. */
export async function drawImage(
  source: Blob | ImageBitmap,
  mimeType: string,
  profile: ImageProfile,
  createSurface: (width: number, height: number) => Surface,
): Promise<Blob> {
  const bitmap = source instanceof Blob ? await openPicture(source, mimeType) : source;
  try {
    const { context, toJpeg } = createSurface(profile.width, profile.height);
    // JPEG has no transparency. Without this, see-through areas would come out black.
    context.fillStyle = profile.background;
    context.fillRect(0, 0, profile.width, profile.height);
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    const at = placeImage(bitmap, profile);
    context.drawImage(bitmap, at.x, at.y, at.width, at.height);

    // Past its size limit a browser hands out a canvas that ignores drawing, and the
    // result would be an empty picture.
    const corner = context.getImageData(profile.width - 1, profile.height - 1, 1, 1).data;
    if (corner[3] !== 255) {
      throw new UnsupportedConversionError('This picture is too large for this browser to convert.');
    }

    for (const quality of QUALITY_STEPS) {
      const blob = await toJpeg(quality);
      if (!blob || blob.type !== 'image/jpeg') {
        throw new UnsupportedConversionError('This browser cannot create JPEG files.');
      }
      if (blob.size <= profile.maxBytes) return blob;
    }
    throw new Error('This picture is too detailed to fit the platform’s file size limit.');
  } finally {
    bitmap.close();
  }
}
