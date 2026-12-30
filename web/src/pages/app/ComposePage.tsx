import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { PLATFORM_CAPABILITIES, PLATFORM_DISPLAY_ORDER, type PlatformKey } from '@kinsopa/shared';
import { PlatformIcon } from '../../components/brand/PlatformIcon';
import { PostPreview } from '../../components/preview/PostPreview';
import { PlatformMark } from '../../components/PlatformMark';
import { Button } from '../../components/ui/Button';
import { PageHeader } from '../../components/ui/Card';
import { EmptyState } from '../../components/ui/Feedback';
import { useToast } from '../../components/ui/Toast';
import { errorMessage } from '../../lib/errors';
import { useConnections, useCreatePost } from '../../lib/queries';
import { useWorkspaceState } from '../../lib/workspace';

/** Editor on the left, live preview on the right, actions always in reach. */
export function ComposePage() {
  const { workspaceId, workspace } = useWorkspaceState();
  const connections = useConnections(workspaceId);
  const createPost = useCreatePost(workspaceId);
  const toast = useToast();
  const navigate = useNavigate();
  const [body, setBody] = useState('');
  const [platform, setPlatform] = useState<PlatformKey>('instagram');
  const [view, setView] = useState<'edit' | 'preview'>('edit');

  if (!workspaceId) {
    return (
      <EmptyState
        title="Create your first workspace"
        description="Then you can start writing."
        action={<Button onClick={() => navigate('/onboarding')}>Set up a workspace</Button>}
      />
    );
  }

  const accounts = connections.data?.accounts ?? [];
  const limit = PLATFORM_CAPABILITIES[platform].text.maxChars;
  const tooLong = body.length > limit;

  const save = () =>
    createPost.mutate(
      { body: body.trim() },
      {
        onSuccess: () => {
          toast.success('Draft saved.');
          navigate('/app/posts?tab=draft');
        },
        onError: (error) => toast.error(errorMessage(error, 'Your draft couldn’t be saved.')),
      },
    );

  return (
    <>
      <PageHeader title="New post" />

      <div role="tablist" aria-label="Composer view" className="mb-3 grid grid-cols-2 rounded-control border border-line p-1 lg:hidden">
        {(['edit', 'preview'] as const).map((value) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={view === value}
            onClick={() => setView(value)}
            className={`rounded-control py-1.5 text-[13px] font-semibold capitalize transition-colors ${view === value ? 'brand-gradient text-ink' : 'text-muted hover:text-ink'}`}
          >
            {value}
          </button>
        ))}
      </div>

      <div className="grid gap-4 pb-24 lg:grid-cols-[minmax(0,1fr)_380px]">
        <section className={`${view === 'edit' ? '' : 'hidden'} rounded-card border border-line lg:block`}>
          <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3 text-[13px]">
            {accounts.length ? (
              accounts.map((account) => (
                <span key={account.id} className="flex items-center gap-1.5 rounded-full border border-line px-2.5 py-1">
                  <PlatformMark platform={account.platform} size={14} />
                  {account.displayName}
                </span>
              ))
            ) : (
              <span className="text-muted">
                No accounts connected yet.{' '}
                <Link to="/app/connections" className="font-semibold text-deep-pink underline">
                  See platforms
                </Link>
              </span>
            )}
          </div>
          <label htmlFor="post-body" className="sr-only">
            Post text
          </label>
          <textarea
            id="post-body"
            value={body}
            onChange={(event) => setBody(event.target.value)}
            placeholder="What do you want to say?"
            autoFocus
            className="block min-h-[320px] w-full resize-y bg-transparent px-4 py-4 text-[15px] leading-7 text-ink outline-none"
          />
          <p className={`border-t border-line px-4 py-2.5 text-xs tabular-nums ${tooLong ? 'font-semibold text-[#a3231f]' : 'text-muted'}`}>
            {body.length.toLocaleString()} / {limit.toLocaleString()} for {PLATFORM_CAPABILITIES[platform].label}
          </p>
        </section>

        <aside className={`${view === 'preview' ? '' : 'hidden'} rounded-card bg-soft p-4 lg:block`} aria-label="Preview">
          <div className="mb-4 flex flex-wrap justify-center gap-1">
            {PLATFORM_DISPLAY_ORDER.map((key) => (
              <button
                key={key}
                type="button"
                aria-pressed={platform === key}
                aria-label={`Preview for ${PLATFORM_CAPABILITIES[key].label}`}
                onClick={() => setPlatform(key)}
                className={`rounded-control border p-2 transition-colors ${platform === key ? 'border-deep-pink bg-surface' : 'border-transparent hover:bg-surface'}`}
              >
                <PlatformIcon platform={key} size={18} />
              </button>
            ))}
          </div>
          <PostPreview platform={platform} name={workspace?.name ?? 'Your brand'} text={body || 'Your text appears here.'} />
        </aside>
      </div>

      <div className="fixed inset-x-0 bottom-14 z-20 border-t border-line bg-white/95 px-4 py-3 backdrop-blur lg:bottom-0 lg:left-[248px]">
        <div className="flex flex-wrap items-center justify-end gap-2">
          <span className="mr-auto hidden text-xs text-muted sm:block">Drafts keep your text, not your files.</span>
          <Button variant="secondary" onClick={save} loading={createPost.isPending} disabled={!body.trim()}>
            Save draft
          </Button>
          <Button disabled>Publish · Coming soon</Button>
        </div>
      </div>
    </>
  );
}
