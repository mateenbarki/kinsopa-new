import { useOutletContext } from 'react-router-dom';

export interface ShellContext {
  openCompose: () => void;
}

/** Actions the app shell exposes to the pages rendered inside it. */
export function useShell(): ShellContext {
  return useOutletContext<ShellContext>();
}
