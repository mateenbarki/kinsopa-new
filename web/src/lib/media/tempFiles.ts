/**
 * Videos on their way through a conversion, in the browser's private file system. They
 * belong to one publish and are removed with it; files a closed tab left behind
 * are removed the next time a video is converted.
 */
export const TEMP_DIRECTORY = 'kinsopa-converted';
const LEFTOVER_AGE_MS = 24 * 60 * 60 * 1000;

let counter = 0;

/** The time is part of the name, so leftovers can be told from another tab's work. */
export function tempFileName(): string {
  counter += 1;
  return `${Date.now()}-${counter}-${Math.random().toString(36).slice(2, 8)}.mp4`;
}

/** Where they are kept, made when it is not there yet. Throws without a file system. */
export async function temporaryDirectory(): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(TEMP_DIRECTORY, { create: true });
}

async function directory(): Promise<FileSystemDirectoryHandle | null> {
  try {
    return await (await navigator.storage.getDirectory()).getDirectoryHandle(TEMP_DIRECTORY);
  } catch {
    return null;
  }
}

export async function removeTempFile(name: string): Promise<void> {
  const folder = await directory();
  // A worker that was just stopped can hold its file a moment longer.
  for (let attempt = 0; folder && attempt < 5; attempt += 1) {
    try {
      await folder.removeEntry(name);
      return;
    } catch (error) {
      if (error instanceof DOMException && error.name === 'NotFoundError') return;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
}

export async function removeLeftoverTempFiles(): Promise<void> {
  const folder = await directory();
  if (!folder) return;
  for await (const name of folder.keys()) {
    const created = Number(name.split('-')[0]);
    if (!(created > Date.now() - LEFTOVER_AGE_MS)) {
      await folder.removeEntry(name).catch(() => undefined);
    }
  }
}
