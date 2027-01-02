import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { PostDTO, StoredMediaDTO } from '@kinsopa/shared';
import { PublishProgress } from '../../components/publish/PublishProgress';
import { ApiClientError } from '../api';
import { detectCapabilities } from '../media/capabilities';
import { convertFile } from '../media/convert';
import { inspectFile } from '../media/files';
import { forgetOldLocalDrafts } from '../media/localDrafts';
import { downloadStored } from '../media/stored';
import { uploadFile } from '../media/upload';
import { mediaLimitsQuery, postInFlight, useApi, usePost, usePosts } from '../queries';
import { useWorkspaceState } from '../workspace';
import { clearMarker, holdLock, isLockHeld, readMarker, writeMarker } from './marker';
import { preparationFor } from './prepare';
import { PublishRun, type PublishInput, type RunState } from './run';

/**
 * Publishing outlives the page it was started on: the run and its progress live here,
 * above the routes, so the user can look at other pages while files are prepared. Once
 * the server has the post, what is shown is the server's own state, which is also what
 * a later visit picks up.
 */
interface PublishContextValue {
  /** False when another post is still being prepared in this tab. */
  start: (input: PublishInput, onRegistered: (postId: string) => void) => boolean;
}

const PublishContext = createContext<PublishContextValue | null>(null);

const IDLE_STATE = (): RunState | null => null;
const NO_SUBSCRIPTION = () => () => undefined;
const DISMISSED_KEY = 'kinsopa.publishing.dismissed';

const isWorking = (state: RunState | null): boolean =>
  state !== null && state.stage !== 'registered' && state.stage !== 'cancelled';

export function PublishProvider({ children }: { children: ReactNode }) {
  const { workspaceId } = useWorkspaceState();
  const request = useApi();
  const queryClient = useQueryClient();

  const [run, setRun] = useState<PublishRun | null>(null);
  const state = useSyncExternalStore(run?.subscribe ?? NO_SUBSCRIPTION, run?.getState ?? IDLE_STATE);
  const [tracked, setTracked] = useState(() => {
    const marker = readMarker();
    return marker?.postId ? { ...marker, postId: marker.postId } : null;
  });
  const [interrupted, setInterrupted] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const onRegistered = useRef<(postId: string) => void>(() => undefined);

  useEffect(() => {
    void forgetOldLocalDrafts();
    const marker = readMarker();
    if (!marker || marker.postId) return;
    // The tab that was preparing files is gone, and its files with it.
    void isLockHeld(marker.lock).then((held) => {
      if (held) return;
      clearMarker();
      setInterrupted(true);
    });
  }, []);

  // Nothing remembered here: the server may still be publishing something, started on
  // another device or before this browser's storage was cleared.
  const looking = !tracked && !run;
  const active = usePosts(looking ? workspaceId : null, { status: 'active' });
  const found = looking ? active.data?.posts[0] : undefined;
  useEffect(() => {
    if (!found || window.sessionStorage.getItem(DISMISSED_KEY) === found.id) return;
    setTracked({
      workspaceId: found.workspaceId,
      postId: found.id,
      scheduled: found.scheduledAt !== null,
      lock: '',
    });
  }, [found]);

  const post = usePost(tracked?.workspaceId ?? null, tracked?.postId ?? null);

  // Deleted since: there is nothing left to report on.
  const gone = post.error instanceof ApiClientError && post.error.status === 404;
  useEffect(() => {
    if (!gone) return;
    clearMarker();
    setTracked(null);
  }, [gone]);

  // The lists elsewhere show the same post: let them see each result as it arrives.
  const settled = post.data ? !postInFlight(post.data.post) : false;
  useEffect(() => {
    if (settled) void queryClient.invalidateQueries({ queryKey: ['posts'] });
  }, [settled, queryClient]);

  const working = isWorking(state);
  useEffect(() => {
    if (!working) return;
    // The browser shows its own question. It cannot bring the files back afterwards.
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [working]);

  const start = useCallback<PublishContextValue['start']>(
    (input, registered) => {
      if (run && isWorking(run.getState())) {
        setExpanded(true);
        return false;
      }
      const next = new PublishRun(input, {
        request,
        limits: () => queryClient.fetchQuery(mediaLimitsQuery(request, input.workspaceId)),
        detect: detectCapabilities,
        convert: convertFile,
        upload: uploadFile,
        inspect: inspectFile,
        stored: (assetId) =>
          request<StoredMediaDTO>(`/v1/workspaces/${input.workspaceId}/media/${assetId}/source`),
        download: downloadStored,
      });
      const lock = `kinsopa-publish-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const marker = { workspaceId: input.workspaceId, scheduled: input.scheduled, lock };
      writeMarker({ ...marker, postId: null });
      onRegistered.current = registered;

      const finished = new Promise<void>((resolve) => {
        const unsubscribe = next.subscribe(() => {
          const { stage, postId } = next.getState();
          if (stage !== 'registered' && stage !== 'cancelled') return;
          unsubscribe();
          resolve();
          void queryClient.invalidateQueries({ queryKey: ['posts'] });
          if (stage === 'cancelled' || !postId) {
            clearMarker();
            return;
          }
          writeMarker({ ...marker, postId });
          setTracked({ ...marker, postId });
          onRegistered.current(postId);
        });
      });
      holdLock(lock, finished);
      setInterrupted(false);
      setTracked(null);
      setRun(next);
      setExpanded(true);
      void next.start();
      return true;
    },
    [queryClient, request, run],
  );

  const dismiss = useCallback(() => {
    if (tracked) window.sessionStorage.setItem(DISMISSED_KEY, tracked.postId);
    clearMarker();
    setRun(null);
    setTracked(null);
    setInterrupted(false);
    setExpanded(false);
  }, [tracked]);

  const cancel = useCallback(() => {
    void run?.cancel();
    setRun(null);
    setExpanded(false);
  }, [run]);

  const prepare = useCallback(
    (from: PostDTO): boolean => {
      const failed = from.variants.filter(
        (target) => target.status === 'failed' || target.status === 'needs_review',
      );
      const input = preparationFor(from, failed);
      if (input) start(input, () => undefined);
      return input !== null;
    },
    [start],
  );

  const minimise = useCallback(() => setExpanded(false), []);
  const expand = useCallback(() => setExpanded(true), []);
  const value = useMemo(() => ({ start }), [start]);
  const trackedPost: PostDTO | null = post.data?.post ?? null;

  return (
    <PublishContext.Provider value={value}>
      {children}
      <PublishProgress
        run={state?.stage === 'cancelled' ? null : state}
        post={trackedPost}
        workspaceId={tracked?.workspaceId ?? workspaceId}
        interrupted={interrupted}
        expanded={expanded}
        canCancel={run?.canCancel ?? false}
        onExpand={expand}
        onMinimise={minimise}
        onDismiss={dismiss}
        onCancel={cancel}
        onRetry={() => void run?.start()}
        onPrepare={prepare}
      />
    </PublishContext.Provider>
  );
}

export function usePublishing(): PublishContextValue {
  const context = useContext(PublishContext);
  if (!context) throw new Error('usePublishing must be used inside PublishProvider.');
  return context;
}
