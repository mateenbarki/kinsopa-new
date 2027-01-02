/**
 * The files of a saved draft, kept on this device.
 *
 * Saving a draft does not upload anything. Its text and accounts go to the server;
 * its files go into this browser's own database, so the draft opens complete here and
 * says which files are missing anywhere else.
 */
import type { MediaFacts } from '@kinsopa/shared';

export type LocalDraftItem =
  | {
      type: 'local';
      kind: 'image' | 'video';
      fileName: string;
      fit: 'crop' | 'pad' | null;
      facts: MediaFacts;
      file: File;
    }
  /** A file that is already stored; only its place in the order is kept. */
  | { type: 'asset'; assetId: string };

interface LocalDraft {
  draftId: string;
  savedAt: number;
  items: LocalDraftItem[];
}

const DATABASE = 'kinsopa';
const STORE = 'draft-files';
const KEEP_MS = 90 * 24 * 60 * 60 * 1000;

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE, { keyPath: 'draftId' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('The local database is blocked.'));
  });
}

async function inStore<T>(
  mode: IDBTransactionMode,
  work: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const database = await openDatabase();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = database.transaction(STORE, mode);
      const request = work(transaction.objectStore(STORE));
      transaction.oncomplete = () => resolve(request.result);
      // Running out of space aborts the transaction rather than failing the request.
      transaction.onabort = () => reject(transaction.error ?? request.error);
      transaction.onerror = () => reject(transaction.error ?? request.error);
    });
  } finally {
    database.close();
  }
}

/** False when this browser could not keep the files, which the user should hear. */
export async function saveLocalDraft(draftId: string, items: LocalDraftItem[]): Promise<boolean> {
  try {
    if (!items.some((item) => item.type === 'local')) {
      await forgetLocalDraft(draftId);
      return true;
    }
    const draft: LocalDraft = { draftId, savedAt: Date.now(), items };
    await inStore('readwrite', (store) => store.put(draft));
    return true;
  } catch {
    return false;
  }
}

/** Null when this device does not have the draft's files. */
export async function loadLocalDraft(draftId: string): Promise<LocalDraftItem[] | null> {
  try {
    const draft = await inStore<LocalDraft | undefined>('readonly', (store) => store.get(draftId));
    return draft?.items ?? null;
  } catch {
    return null;
  }
}

export async function forgetLocalDraft(draftId: string): Promise<void> {
  try {
    await inStore('readwrite', (store) => store.delete(draftId));
  } catch {
    // Nothing was stored, or nothing can be: either way there is nothing to forget.
  }
}

/** Removes files of drafts nobody opened for months, or deleted on another device. */
export async function forgetOldLocalDrafts(): Promise<void> {
  try {
    const drafts = await inStore<LocalDraft[]>('readonly', (store) => store.getAll());
    for (const draft of drafts) {
      if (draft.savedAt < Date.now() - KEEP_MS) await forgetLocalDraft(draft.draftId);
    }
  } catch {
    // Same as above.
  }
}
