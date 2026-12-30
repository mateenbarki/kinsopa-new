import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import type { MeDTO, WorkspaceSummaryDTO } from '@kinsopa/shared';
import { useMe } from './queries';
import { useAuthState } from './auth';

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
  const { isSignedIn, isLoaded } = useAuthState();
  const { data, isLoading, error, refetch } = useMe(isLoaded && isSignedIn);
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
