import { afterEach, beforeEach, vi } from 'vitest';
import { cleanup } from '@testing-library/react';

/** jsdom has no object URLs; these are counted so a leak is visible. */
export const objectUrls = new Map<string, Blob>();
let counter = 0;

beforeEach(() => {
  objectUrls.clear();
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
