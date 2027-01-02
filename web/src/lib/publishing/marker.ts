/**
 * What this browser remembers about the last publish, so a reload or a closed tab can
 * be answered: the post that is on its way, or the one that never got that far.
 *
 * The post itself and its jobs are on the server. This only says which one to show.
 */
export interface PublishMarker {
  workspaceId: string;
  /** Null until the server has the post and its jobs. */
  postId: string | null;
  scheduled: boolean;
  /** Names the lock the working tab holds while files are still on this device. */
  lock: string;
}

const KEY = 'kinsopa.publishing';

export function readMarker(): PublishMarker | null {
  try {
    const value = JSON.parse(window.localStorage.getItem(KEY) ?? 'null') as PublishMarker | null;
    return value && typeof value.workspaceId === 'string' ? value : null;
  } catch {
    return null;
  }
}

export function writeMarker(marker: PublishMarker): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(marker));
  } catch {
    // Without storage the post still publishes; only the reminder is lost.
  }
}

export function clearMarker(): void {
  try {
    window.localStorage.removeItem(KEY);
  } catch {
    // Same as above.
  }
}

/** Holds a lock the browser releases by itself when the tab goes away. */
export function holdLock(name: string, until: Promise<unknown>): void {
  void navigator.locks?.request(name, () => until.catch(() => undefined));
}

/** True while the tab that started this publish is still working on it. */
export async function isLockHeld(name: string): Promise<boolean> {
  const state = await navigator.locks?.query();
  return state?.held?.some((lock) => lock.name === name) ?? false;
}
