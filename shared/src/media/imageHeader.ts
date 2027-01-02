/**
 * What an image file really is, read from its first bytes.
 *
 * Pure and dependency-free, so the browser's planner and the API's validation
 * agree on the same dimensions. That matters most for phone photos: the pixels of
 * a portrait JPEG are often stored sideways with an EXIF orientation, and a width
 * and height read without it would put the picture in the wrong aspect ratio.
 */

/** How much of the file is enough: metadata blocks can push the size this far in. */
export const IMAGE_HEADER_BYTES = 1024 * 1024;

export interface ImageHeader {
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif' | 'image/heic' | 'image/avif';
  /** As displayed, with the orientation applied. Null when the header does not say. */
  width: number | null;
  height: number | null;
  /** EXIF orientation, 1–8. 1 means the pixels are already upright. */
  orientation: number;
}

const ascii = (bytes: Uint8Array, start: number, length: number): string =>
  String.fromCharCode(...bytes.subarray(start, start + length));

const viewOf = (bytes: Uint8Array): DataView =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

/** The orientation tag (0x0112) of a TIFF block, or 1. */
function tiffOrientation(bytes: Uint8Array): number {
  if (bytes.length < 14) return 1;
  const order = ascii(bytes, 0, 2);
  if (order !== 'II' && order !== 'MM') return 1;
  const little = order === 'II';
  const view = viewOf(bytes);
  const directory = view.getUint32(4, little);
  if (directory + 2 > bytes.length) return 1;
  const entries = view.getUint16(directory, little);
  for (let index = 0; index < entries; index += 1) {
    const entry = directory + 2 + index * 12;
    if (entry + 12 > bytes.length) return 1;
    if (view.getUint16(entry, little) !== 0x0112) continue;
    const value = view.getUint16(entry + 8, little);
    return value >= 1 && value <= 8 ? value : 1;
  }
  return 1;
}

function upright(
  mimeType: ImageHeader['mimeType'],
  width: number,
  height: number,
  orientation = 1,
): ImageHeader {
  const known = width > 0 && height > 0;
  const sideways = orientation >= 5;
  return {
    mimeType,
    width: known ? (sideways ? height : width) : null,
    height: known ? (sideways ? width : height) : null,
    orientation,
  };
}

function jpeg(bytes: Uint8Array): ImageHeader {
  const view = viewOf(bytes);
  let orientation = 1;
  let offset = 2;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) break;
    const marker = bytes[offset + 1]!;
    if (marker === 0xff) {
      offset += 1;
      continue;
    }
    const length = view.getUint16(offset + 2);
    const isFrame =
      marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isFrame) {
      if (offset + 9 > bytes.length) break;
      return upright(
        'image/jpeg',
        view.getUint16(offset + 7),
        view.getUint16(offset + 5),
        orientation,
      );
    }
    if (marker === 0xe1 && ascii(bytes, offset + 4, 4) === 'Exif') {
      orientation = tiffOrientation(bytes.subarray(offset + 10, offset + 2 + length));
    }
    if (marker === 0xda) break;
    offset += 2 + length;
  }
  return upright('image/jpeg', 0, 0, orientation);
}

function webp(bytes: Uint8Array): ImageHeader {
  const view = viewOf(bytes);
  const chunk = ascii(bytes, 12, 4);
  if (bytes.length < 30) return upright('image/webp', 0, 0);
  if (chunk === 'VP8X') {
    const width = 1 + bytes[24]! + (bytes[25]! << 8) + (bytes[26]! << 16);
    const height = 1 + bytes[27]! + (bytes[28]! << 8) + (bytes[29]! << 16);
    return upright('image/webp', width, height);
  }
  if (chunk === 'VP8 ') {
    return upright(
      'image/webp',
      view.getUint16(26, true) & 0x3fff,
      view.getUint16(28, true) & 0x3fff,
    );
  }
  if (chunk === 'VP8L') {
    const bits = view.getUint32(21, true);
    return upright('image/webp', (bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
  }
  return upright('image/webp', 0, 0);
}

const HEIC_BRANDS = new Set(['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx', 'mif1', 'msf1']);

/** Null when the bytes are not an image format this app knows. */
export function readImageHeader(bytes: Uint8Array): ImageHeader | null {
  if (bytes.length < 12) return null;
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return jpeg(bytes);
  if (ascii(bytes, 0, 8) === '\x89PNG\r\n\x1a\n') {
    if (bytes.length < 24 || ascii(bytes, 12, 4) !== 'IHDR') return upright('image/png', 0, 0);
    const view = viewOf(bytes);
    return upright('image/png', view.getUint32(16), view.getUint32(20));
  }
  if (['GIF87a', 'GIF89a'].includes(ascii(bytes, 0, 6))) {
    const view = viewOf(bytes);
    return upright('image/gif', view.getUint16(6, true), view.getUint16(8, true));
  }
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') return webp(bytes);
  if (ascii(bytes, 4, 4) === 'ftyp') {
    const brand = ascii(bytes, 8, 4);
    // Their size lives behind a property index; the decoder reports it instead.
    if (brand === 'avif' || brand === 'avis') return upright('image/avif', 0, 0);
    if (HEIC_BRANDS.has(brand)) return upright('image/heic', 0, 0);
  }
  return null;
}
