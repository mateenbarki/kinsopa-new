/** The part of libheif-js this app uses; the package's own types do not cover it. */
declare module 'libheif-js/libheif-wasm/libheif.js' {
  interface HeifPicture {
    is_primary(): boolean;
    get_width(): number;
    get_height(): number;
    display(target: ImageData, done: (result: ImageData | null) => void): void;
  }
  interface Libheif {
    HeifDecoder: new () => { decode(data: Uint8Array): HeifPicture[] };
  }
  const createLibheif: (options: { wasmBinary: ArrayBuffer }) => Libheif;
  export default createLibheif;
}
