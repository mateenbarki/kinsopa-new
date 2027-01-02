import { afterEach, beforeEach, vi } from 'vitest';
import { cleanup } from '@testing-library/react';
import { readImageHeader } from '@kinsopa/shared';

/** jsdom has no object URLs; these are counted so a leak is visible. */
export const objectUrls = new Map<string, Blob>();
let counter = 0;

/** jsdom decodes no pictures: this one opens whatever has a header that states a size. */
class TestImage {
  onload = () => {};
  onerror = () => {};
  naturalWidth = 0;
  naturalHeight = 0;
  set src(url: string) {
    void objectUrls.get(url)!.arrayBuffer().then((bytes) => {
      const header = readImageHeader(new Uint8Array(bytes));
      this.naturalWidth = header?.width ?? 0;
      this.naturalHeight = header?.height ?? 0;
      if (this.naturalWidth) this.onload();
      else this.onerror();
    });
  }
}

beforeEach(() => {
  objectUrls.clear();
  vi.stubGlobal('Image', TestImage);
  URL.createObjectURL = (blob: Blob | MediaSource) => {
    const url = `blob:test/${(counter += 1)}`;
    objectUrls.set(url, blob as Blob);
    return url;
  };
  URL.revokeObjectURL = (url: string) => void objectUrls.delete(url);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  window.sessionStorage.clear();
});
