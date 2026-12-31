import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { PLATFORM_CAPABILITIES, type PlatformKey } from '@kinsopa/shared';
import { PlatformIcon } from '../../components/brand/PlatformIcon';
import { PostPreview } from '../../components/preview/PostPreview';
import { PlatformMark } from '../../components/PlatformMark';
import { Button } from '../../components/ui/Button';
import { EmptyState, ErrorState, LoadingBlock } from '../../components/ui/Feedback';
import { useToast } from '../../components/ui/Toast';
import { errorMessage } from '../../lib/errors';
import { getPostType, postTypeOf, type PostTypeDefinition } from '../../lib/postTypes';
import { useConnections, useCreatePost, usePost, useUpdatePost } from '../../lib/queries';
import { useWorkspaceState } from '../../lib/workspace';

/** Editor on the left, live preview on the right, actions always in reach. */
export function ComposePage() {
  const [params] = useSearchParams();
  const draftId = params.get('draft');
  const { workspaceId } = useWorkspaceState();
  const draft = usePost(workspaceId, draftId);

  if (!workspaceId) {
    return (
      <EmptyState
        title="Create your first workspace"
        description="Then you can start writing."
        action={
          <Link
            to="/onboarding"
            className="inline-flex h-10 items-center rounded-control bg-rose px-5 text-sm font-semibold text-white hover:bg-rose-hover"
          >
            Set up a workspace
          </Link>
        }
      />
    );
  }

  if (draftId) {
    if (draft.isLoading) return <LoadingBlock label="Loading your draft" />;
    if (draft.error) {
      return (
        <ErrorState
          message={errorMessage(draft.error, 'That draft couldn’t be loaded.')}
          onRetry={() => void draft.refetch()}
        />
      );
    }
    if (!draft.data) return null;

    const { post } = draft.data;
    return (
      <PostEditor
        key={post.id}
        draftId={post.id}
        type={getPostType(postTypeOf(post))}
        initialBody={post.body}
        initialAccountIds={post.variants
          .filter((variant) => !variant.isOriginal && variant.socialAccountId)
          .map((variant) => variant.socialAccountId as string)}
      />
    );
  }

  return <PostEditor type={getPostType(params.get('type'))} initialBody="" initialAccountIds={[]} />;
}

function PostEditor({
  type,
  draftId,
  initialBody,
  initialAccountIds,
}: {
  type: PostTypeDefinition;
  draftId?: string;
  initialBody: string;
  initialAccountIds: string[];
}) {
  const { workspaceId, workspace } = useWorkspaceState();
  const connections = useConnections(workspaceId);
  const createPost = useCreatePost(workspaceId);
  const updatePost = useUpdatePost(workspaceId, draftId ?? null);
  const toast = useToast();
  const navigate = useNavigate();

  const [body, setBody] = useState(initialBody);
  // `null` means "everything that fits", which is what a new post starts with.
  const [chosen, setChosen] = useState<string[] | null>(draftId ? initialAccountIds : null);
  const [platform, setPlatform] = useState<PlatformKey | null>(null);
  const [view, setView] = useState<'edit' | 'preview'>('edit');

  const compatible = (connections.data?.accounts ?? []).filter(
    (account) =>
      account.status !== 'disconnected' &&
      type.platforms.includes(account.platform as PlatformKey),
  );
  const selected = chosen ?? (draftId ? [] : compatible.map((account) => account.id));
  const firstSelected = compatible.find((account) => selected.includes(account.id));
  const activePlatform: PlatformKey =
    platform && type.platforms.includes(platform)
      ? platform
      : ((firstSelected?.platform as PlatformKey | undefined) ?? type.platforms[0]!);

  const limit = PLATFORM_CAPABILITIES[activePlatform].text.maxChars;
  const tooLong = body.length > limit;
  const saving = createPost.isPending || updatePost.isPending;

  const toggleAccount = (accountId: string) =>
    setChosen((current) => {
      const list = current ?? (draftId ? [] : compatible.map((account) => account.id));
      return list.includes(accountId)
        ? list.filter((id) => id !== accountId)
        : [...list, accountId];
    });

  const save = () => {
    const onError = (error: unknown) =>
      toast.error(errorMessage(error, 'Your draft couldn’t be saved.'));

    if (draftId) {
      updatePost.mutate(
        { body: body.trim(), socialAccountIds: selected, postType: type.key },
        {
          onSuccess: () => {
            toast.success('Draft updated.');
            navigate('/app/home');
          },
          onError,
        },
      );
      return;
    }

    createPost.mutate(
      { body: body.trim(), socialAccountIds: selected, postType: type.key },
      {
        onSuccess: () => {
          toast.success('Draft saved.');
          navigate('/app/posts?tab=draft');
        },
        onError,
      },
    );
  };

  return (
    <>
      <header className="pb-5">
        <Link
          to="/app/create"
          className="inline-flex items-center gap-1.5 rounded-control border border-line bg-surface px-3 py-2 text-[13px] font-medium text-ink transition-colors hover:bg-soft"
        >
          <ArrowLeft className="size-4" aria-hidden="true" />
          Back
        </Link>
        <h1 className="mt-3 font-heading text-2xl font-semibold text-ink">
          {draftId ? 'Edit draft' : `New ${type.label.toLowerCase()}`}
        </h1>
        <p className="mt-1 text-sm text-muted">
          {draftId
            ? 'Only drafts can be changed. Your text follows to every account below.'
            : `Pick the accounts this ${type.label.toLowerCase()} goes to.`}
        </p>
      </header>

      <div
        role="tablist"
        aria-label="Composer view"
        className="mb-3 grid grid-cols-2 rounded-control border border-line p-1 lg:hidden"
      >
        {(['edit', 'preview'] as const).map((value) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={view === value}
            onClick={() => setView(value)}
            className={`rounded-control py-1.5 text-[13px] font-semibold capitalize transition-colors ${view === value ? 'bg-rose text-white' : 'text-muted hover:text-ink'}`}
          >
            {value}
          </button>
        ))}
      </div>

      <div className="grid gap-4 pb-24 lg:grid-cols-[minmax(0,1fr)_380px]">
        <section className={`${view === 'edit' ? '' : 'hidden'} rounded-card border border-line bg-surface lg:block`}>
          <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3 text-[13px]">
            {compatible.length ? (
              compatible.map((account) => {
                const on = selected.includes(account.id);
                return (
                  <button
                    key={account.id}
                    type="button"
                    aria-pressed={on}
                    onClick={() => toggleAccount(account.id)}
                    className={`flex items-center gap-1.5 rounded-control border px-2.5 py-1 transition-colors ${
                      on
                        ? 'border-rose bg-accent-soft font-medium text-ink'
                        : 'border-line text-muted hover:bg-soft hover:text-ink'
                    }`}
                  >
                    <PlatformMark platform={account.platform} size={14} />
                    {account.displayName}
                  </button>
                );
              })
            ) : (
              <span className="text-muted">
                No accounts connected for this kind of post.{' '}
                <Link to="/app/connections" className="font-semibold text-rose underline transition-colors hover:text-rose-hover">
                  Connect one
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
            {body.length.toLocaleString()} / {limit.toLocaleString()} for {PLATFORM_CAPABILITIES[activePlatform].label}
          </p>
        </section>

        <aside className={`${view === 'preview' ? '' : 'hidden'} rounded-card border border-line bg-soft p-4 lg:block`} aria-label="Preview">
          <div className="mb-4 flex flex-wrap justify-center gap-1">
            {type.platforms.map((key) => (
              <button
                key={key}
                type="button"
                aria-pressed={activePlatform === key}
                aria-label={`Preview for ${PLATFORM_CAPABILITIES[key].label}`}
                onClick={() => setPlatform(key)}
                className={`rounded-control border p-2 transition-colors ${activePlatform === key ? 'border-rose bg-surface' : 'border-transparent hover:bg-surface'}`}
              >
                <PlatformIcon platform={key} size={18} />
              </button>
            ))}
          </div>
          <PostPreview
            platform={activePlatform}
            name={workspace?.name ?? 'Your brand'}
            text={body || 'Your text appears here.'}
          />
        </aside>
      </div>

      <div className="fixed inset-x-0 bottom-14 z-20 border-t border-line bg-white/95 px-4 py-3 backdrop-blur lg:bottom-0 lg:left-[248px]">
        <div className="mx-auto flex w-full max-w-[1100px] flex-wrap items-center justify-end gap-2">
          <span className="mr-auto hidden text-xs text-muted sm:block">
            Drafts keep your text, not your files.
          </span>
          <Button variant="secondary" onClick={save} loading={saving} disabled={!body.trim()}>
            {draftId ? 'Save changes' : 'Save draft'}
          </Button>
          <Button disabled>Publish · Coming soon</Button>
        </div>
      </div>
    </>
  );
}
