import { useOutletContext } from 'react-router-dom';

export interface ShellContext {
  /** Opens the "Create a new post" page, where the post type is chosen first. */
  openCreate: () => void;
}

/** Actions the app shell exposes to the pages rendered inside it. */
export function useShell(): ShellContext {
  return useOutletContext<ShellContext>();
}
