import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { MeDTO, WorkspaceSummaryDTO } from '@kinsopa/shared';
import { useMe } from './queries';
import { useAuthState } from './auth';
import { ApiClientError } from './api';

const STORAGE_KEY = 'kinsopa.activeWorkspace';

interface WorkspaceState {
  me: MeDTO | undefined;
  isLoading: boolean;
  error: unknown;
  workspaces: WorkspaceSummaryDTO[];
  workspaceId: string | null;
  workspace: WorkspaceSummaryDTO | null;
  setWorkspaceId: (id: string) => void;
  refresh: () => void;
}

const WorkspaceContext = createContext<WorkspaceState | null>(null);

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const { isSignedIn, isLoaded, signOut } = useAuthState();
  const { data, isLoading, error, refetch } = useMe(isLoaded && isSignedIn);

  // A session the API no longer accepts — expired, or a demo session from before
  // a restart — is signed out, rather than leaving the app on an error screen
  // whose "try again" can never succeed.
  const unauthorized = error instanceof ApiClientError && error.status === 401;
  const signedOutFor = useRef<unknown>(null);
  useEffect(() => {
    // Once per failed session: signing out on every render would fight Clerk.
    if (!unauthorized || signedOutFor.current === error) return;
    signedOutFor.current = error;
    void signOut();
  }, [unauthorized, error, signOut]);
  const [selectedId, setSelectedId] = useState<string | null>(() =>
    typeof window === 'undefined' ? null : window.localStorage.getItem(STORAGE_KEY),
  );

  const workspaces = data?.workspaces ?? [];

  const resolvedId = useMemo(() => {
    if (selectedId && workspaces.some((workspace) => workspace.id === selectedId)) {
      return selectedId;
    }
    return data?.activeWorkspaceId ?? workspaces[0]?.id ?? null;
  }, [selectedId, workspaces, data?.activeWorkspaceId]);

  useEffect(() => {
    if (resolvedId) window.localStorage.setItem(STORAGE_KEY, resolvedId);
  }, [resolvedId]);

  const setWorkspaceId = useCallback((id: string) => {
    setSelectedId(id);
    window.localStorage.setItem(STORAGE_KEY, id);
  }, []);

  const value = useMemo<WorkspaceState>(
    () => ({
      me: data,
      isLoading: isLoaded && isSignedIn ? isLoading : false,
      error,
      workspaces,
      workspaceId: resolvedId,
      workspace: workspaces.find((workspace) => workspace.id === resolvedId) ?? null,
      setWorkspaceId,
      refresh: () => void refetch(),
    }),
    [data, isLoaded, isSignedIn, isLoading, error, workspaces, resolvedId, setWorkspaceId, refetch],
  );

  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
}

export function useWorkspaceState(): WorkspaceState {
  const context = useContext(WorkspaceContext);
  if (!context) throw new Error('useWorkspaceState must be used inside WorkspaceProvider.');
  return context;
}
