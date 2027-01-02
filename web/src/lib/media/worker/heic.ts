/**
 * HEIC photos in browsers that cannot open them, which is all of them but Safari.
 *
 * libheif is about half a megabyte of WebAssembly. This module, and the library with it,
 * is only loaded for a HEIC photo the browser itself has refused.
 */
import createLibheif from 'libheif-js/libheif-wasm/libheif.js';
import wasmUrl from 'libheif-js/libheif-wasm/libheif.wasm?url';
import { UnsupportedConversionError } from './messages';

/** Pixels are held uncompressed, four bytes each: past this a phone runs out of memory. */
const MAX_PIXELS = 64_000_000;

export async function decodeHeic(file: Blob): Promise<ImageBitmap> {
  let wasmBinary: ArrayBuffer;
  try {
    const response = await fetch(wasmUrl);
    if (!response.ok) throw new Error(String(response.status));
    wasmBinary = await response.arrayBuffer();
  } catch (error) {
    throw new Error('The HEIC reader could not be loaded. Check your connection and try again.', {
      cause: error,
    });
  }
  const library = createLibheif({ wasmBinary });

  // The decoder turns and mirrors the picture the way the camera recorded it.
  const pictures = new library.HeifDecoder().decode(new Uint8Array(await file.arrayBuffer()));
  const primary = pictures.find((picture) => picture.is_primary()) ?? pictures[0];
  if (!primary) throw new Error('This HEIC photo is damaged or uses a format we cannot read.');
  const [width, height] = [primary.get_width(), primary.get_height()];
  if (width * height > MAX_PIXELS) {
    throw new UnsupportedConversionError('This HEIC photo is too large to open in this browser.');
  }
  const pixels = new ImageData(width, height);
  await new Promise<void>((resolve, reject) => {
    primary.display(pixels, (result) =>
      result ? resolve() : reject(new Error('This HEIC photo could not be read completely.')),
    );
  });
  return createImageBitmap(pixels);
}
