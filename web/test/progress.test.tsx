/** What the user is told while a post is on its way, and after coming back. */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PostDTO } from '@kinsopa/shared';
import { PublishProgress } from '../src/components/publish/PublishProgress';
import { ToastProvider } from '../src/components/ui/Toast';
import { PublishProvider, usePublishing } from '../src/lib/publishing/PublishProvider';
import { progressView } from '../src/lib/publishing/progress';
import type { PublishInput, RunFile, RunState } from '../src/lib/publishing/run';
import { phoneVideo, post, variant, videoFacts } from './helpers';

vi.mock('../src/lib/auth', () => {
  const state = { getToken: async () => null, isLoaded: true, isSignedIn: true };
  return { useAuthState: () => state };
});
vi.mock('../src/lib/workspace', () => ({ useWorkspaceState: () => ({ workspaceId: 'workspace-1' }) }));

const file = (overrides: Partial<RunFile> = {}): RunFile => ({
  key: '0:x',
  fileName: 'clip.webm',
  kind: 'video',
  note: 'MP4 for Instagram',
  needsConversion: true,
  phase: 'waiting',
  progress: null,
  sizeBytes: 1000,
  sentBytes: 0,
  ...overrides,
});
const run = (overrides: Partial<RunState> = {}): RunState => ({
  stage: 'preparing',
  scheduled: false,
  checked: true,
  files: [file()],
  failure: null,
  postId: null,
  ...overrides,
});

describe('the numbers', () => {
  it('shows none while there is nothing to measure', () => {
    expect(progressView(run({ checked: false, files: [] }), null).value).toBeNull();
    expect(progressView(run({ files: [file({ phase: 'converting' })] }), null).value).toBeNull();
    expect(progressView(run({ stage: 'submitting' }), null).value).toBeNull();
  });

  it('follows the encoder, then the bytes that were sent', () => {
    const half = [file({ phase: 'converting', progress: 0.5 }), file({ key: '1:x' })];
    expect(progressView(run({ files: half }), null).value).toBe(0.25);
    const sending = [file({ phase: 'uploading', sentBytes: 250 }), file({ key: '1:x', sizeBytes: 1000 })];
    expect(progressView(run({ stage: 'uploading', files: sending }), null).value).toBe(0.125);
  });

  it('does not call an upload finished while it is being checked', () => {
    const view = progressView(
      run({ stage: 'uploading', files: [file({ phase: 'checking', sentBytes: 1000 })] }),
      null,
    );
    expect(view).toMatchObject({ value: null, status: 'Checking the uploaded files…' });
  });
});

describe('the words', () => {
  const stateOf = (view: ReturnType<typeof progressView>) =>
    Object.fromEntries(view.steps.map((step) => [step.key, step.state]));

  it('moves through the stages in order', () => {
    expect(stateOf(progressView(run(), null))).toEqual({
      checked: 'done', prepared: 'working', uploaded: 'waiting', published: 'waiting',
    });
    expect(stateOf(progressView(run({ stage: 'uploading' }), null))).toMatchObject({
      prepared: 'done', uploaded: 'working',
    });
    expect(stateOf(progressView(run({ stage: 'registered' }), null))).toMatchObject({
      uploaded: 'done', published: 'working',
    });
  });

  it('says when originals are used, and leaves files out of a text post', () => {
    const originals = progressView(run({ files: [file({ needsConversion: false, phase: 'ready' })] }), null);
    expect(originals.steps[1]!.label).toContain('No conversion needed');
    expect(progressView(run({ files: [] }), null).steps.map((step) => step.key)).toEqual(['published']);
  });

  it('tells every destination state apart', () => {
    const view = progressView(
      null,
      post([
        variant('instagram', { status: 'processing' }),
        variant('facebook', { status: 'published', remoteUrl: 'https://fb.test/1' }),
        variant('tiktok', { status: 'queued', attempts: 1, errorMessage: 'Too many requests.' }),
        variant('threads', { status: 'failed', errorMessage: 'Rejected.' }),
        variant('linkedin', { status: 'queued' }),
      ]),
    );
    expect(view.destinations.map((entry) => entry.label)).toEqual([
      'Processing at Instagram', 'Published', 'Retrying soon', 'Failed', 'Waiting',
    ]);
    expect(view.destinations[2]!.detail).toBe('Too many requests.');
    expect(view.finished).toBe(false);
  });

  it('knows a scheduled post from one that is going out now', () => {
    const at = (when: number) => ({ scheduledAt: new Date(Date.now() + when).toISOString() });
    expect(progressView(null, post([variant('facebook')], at(60_000)))).toMatchObject({
      title: 'Your post is scheduled', finished: true,
    });
    expect(progressView(null, post([variant('facebook')], at(-60_000)))).toMatchObject({
      title: 'Publishing your post', finished: false,
    });
  });
});

const wrap = (children: React.ReactNode) => (
  <MemoryRouter>
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ToastProvider>{children}</ToastProvider>
    </QueryClientProvider>
  </MemoryRouter>
);

describe('the dialog', () => {
  const show = (state: RunState, handlers = {}) =>
    render(
      wrap(
        <PublishProgress
          run={state} post={null} workspaceId="w" interrupted={false} expanded canCancel
          onExpand={vi.fn()} onMinimise={vi.fn()} onDismiss={vi.fn()} onCancel={vi.fn()}
          onRetry={vi.fn()} onPrepare={vi.fn()} {...handlers}
        />,
      ),
    );

  it('claims a percentage only when it has one', () => {
    const view = show(run({ files: [file({ phase: 'converting' })] }));
    expect(screen.getByRole('progressbar').hasAttribute('aria-valuenow')).toBe(false);
    view.unmount();
    show(run({ files: [file({ phase: 'converting', progress: 0.42 })] }));
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('42');
    expect(screen.getByText(/Keep this tab open/)).toBeTruthy();
  });

  it('offers what can be done about a failure', () => {
    const onRetry = vi.fn();
    show(run({ failure: { message: 'No connection.', action: 'retry' } }), { onRetry });
    expect(screen.getByRole('alert').textContent).toBe('No connection.');
    screen.getByRole('button', { name: 'Try again' }).click();
    expect(onRetry).toHaveBeenCalled();
  });

  it('offers no way round a file this device cannot prepare', () => {
    show(run({ failure: { message: 'No encoder.', action: 'none' } }));
    expect(screen.getByText('No encoder.')).toBeTruthy();
    expect(screen.queryByText(/server/i)).toBeNull();
    expect(screen.queryByText('Try again')).toBeNull();
  });
});

describe('leaving and coming back', () => {
  let current: PostDTO;
  let active: PostDTO[];
  let found: boolean;
  const KEY = 'kinsopa.publishing';
  const remember = (postId: string | null) =>
    window.localStorage.setItem(
      KEY,
      JSON.stringify({ workspaceId: 'workspace-1', postId, scheduled: false, lock: 'gone' }),
    );
  const closing = () => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };

  beforeEach(() => {
    current = post([variant('facebook', { status: 'publishing' })]);
    active = [];
    found = true;
    const json = (body: object, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.includes('status=active')) return json({ posts: active, nextCursor: null });
      if (url.endsWith('/limits')) return new Promise(() => {});
      return found ? json({ post: current }) : json({ error: { code: 'not_found', message: '' } }, 404);
    });
  });

  it('warns while files are still on the device, and not before or after', async () => {
    let start: ReturnType<typeof usePublishing>['start'];
    const Page = () => {
      start = usePublishing().start;
      return null;
    };
    render(wrap(<PublishProvider><Page /></PublishProvider>));
    expect(closing()).toBe(false);

    const input: PublishInput = {
      workspaceId: 'workspace-1', postId: null, postType: 'video', scheduled: false,
      accounts: [{ id: 'facebook-1', platform: 'facebook' }],
      media: [{ source: 'local', fileName: 'a.mov', kind: 'video', fit: null, file: phoneVideo(), facts: videoFacts() }],
      then: {
        kind: 'publish',
        payload: () => ({ postType: 'video', body: '', hashtags: [], targets: [] }),
      },
    };
    act(() => void start!(input, vi.fn()));
    expect(await screen.findByRole('dialog')).toBeTruthy();
    expect(closing()).toBe(true);
    act(() => screen.getByRole('button', { name: 'Cancel' }).click());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(closing()).toBe(false);
  });

  it('picks up a post that was handed over before the page was closed', async () => {
    remember('post-1');
    render(wrap(<PublishProvider>{null}</PublishProvider>));
    expect(await screen.findByText('Publishing your post')).toBeTruthy();
    expect(closing()).toBe(false);
  });

  it('follows the destination from waiting to published, then stops asking', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let reads = 0;
      const answer = globalThis.fetch;
      vi.stubGlobal('fetch', (url: string) => {
        if (url.endsWith('/posts/post-1')) reads += 1;
        return answer(url);
      });
      current = post([variant('facebook')]);
      remember('post-1');
      render(wrap(<PublishProvider>{null}</PublishProvider>));
      const card = await screen.findByText('Publishing your post');
      act(() => card.closest('button')!.click());
      const steps = [
        [variant('facebook'), 'Waiting'],
        [variant('facebook', { status: 'publishing' }), 'Publishing'],
        [variant('facebook', { status: 'processing' }), 'Processing at Facebook'],
        [variant('facebook', { status: 'published' }), 'Published'],
      ] as const;
      for (const [destination, label] of steps) {
        current = post([destination]);
        await act(() => vi.advanceTimersByTimeAsync(4100));
        expect(screen.getByText(label)).toBeTruthy();
      }
      const settled = reads;
      await act(() => vi.advanceTimersByTimeAsync(20_000));
      expect(reads).toBe(settled);
    } finally {
      vi.useRealTimers();
    }
  });

  it('finds a post that is going out even when this browser knows nothing', async () => {
    active = [current];
    render(wrap(<PublishProvider>{null}</PublishProvider>));
    expect(await screen.findByText('Publishing your post')).toBeTruthy();
  });

  it('forgets a post that no longer exists', async () => {
    remember('post-1');
    found = false;
    render(wrap(<PublishProvider>{null}</PublishProvider>));
    await waitFor(() => expect(window.localStorage.getItem(KEY)).toBeNull());
  });

  it('admits that a post was lost when its tab closed too early', async () => {
    remember(null);
    render(wrap(<PublishProvider>{null}</PublishProvider>));
    expect(await screen.findByText('Your last post was not sent')).toBeTruthy();
    expect(window.localStorage.getItem(KEY)).toBeNull();
  });
});
