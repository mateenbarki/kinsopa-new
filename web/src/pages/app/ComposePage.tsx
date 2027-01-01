import { useMemo } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import type { PlatformKey, PostDTO } from '@kinsopa/shared';
import { AccountSelector } from '../../components/composer/AccountSelector';
import { CaptionEditor } from '../../components/composer/CaptionEditor';
import { MediaDropZone } from '../../components/composer/MediaDropZone';
import { PreviewPanel } from '../../components/composer/PreviewPanel';
import { TikTokOptions } from '../../components/composer/TikTokOptions';
import { useComposer } from '../../components/composer/useComposer';
import { Button } from '../../components/ui/Button';
import { EmptyState, ErrorState, LoadingBlock } from '../../components/ui/Feedback';
import { useToast } from '../../components/ui/Toast';
import { errorMessage } from '../../lib/errors';
import { getPostType, postTypeOf } from '../../lib/postTypes';
import {
  useApi,
  useConnections,
  usePost,
  usePosts,
  usePublishPost,
  useSavePost,
} from '../../lib/queries';
import { useWorkspaceState } from '../../lib/workspace';

/**
 * The composer: accounts and files on the left, previews and the send button on
 * the right. Every rule it enforces comes from the shared capability config, and
 * a disabled button always says what is missing.
 */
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
        typeKey={postTypeOf(post)}
        draft={post}
      />
    );
  }

  return (
    <PostEditor
      typeKey={getPostType(params.get('type')).key}
      draft={null}
    />
  );
}

function PostEditor({
  typeKey,
  draftId,
  draft,
}: {
  typeKey: 'text' | 'image' | 'video' | 'story';
  draftId?: string;
  draft: PostDTO | null;
}) {
  const { workspaceId, workspace } = useWorkspaceState();
  const type = getPostType(typeKey);
  const connections = useConnections(workspaceId);
  const request = useApi();
  const save = useSavePost(workspaceId, draftId ?? null);
  const publish = usePublishPost(workspaceId);
  const recent = usePosts(workspaceId, { status: 'all' });
  const toast = useToast();
  const navigate = useNavigate();

  const composer = useComposer({
    workspaceId,
    postType: type.key,
    accounts: connections.data?.accounts ?? [],
    draft: draft ?? null,
    request: request as never,
  });

  const pastCaptions = useMemo(
    () =>
      [...new Set((recent.data?.posts ?? []).map((post) => post.body.trim()).filter(Boolean))]
        .filter((body) => body !== composer.caption.trim())
        .slice(0, 6),
    [recent.data, composer.caption],
  );

  const onError = (error: unknown, fallback: string) => toast.error(errorMessage(error, fallback));

  const saveDraft = async () => {
    try {
      await save.mutateAsync(composer.payload());
      toast.success(draftId ? 'Draft updated.' : 'Draft saved.');
      navigate('/app/posts?tab=draft');
    } catch (error) {
      onError(error, 'Your draft couldn’t be saved.');
    }
  };

  const publishNow = async () => {
    const payload = composer.payload();
    try {
      let postId = draftId ?? null;
      if (!postId) {
        const created = await save.mutateAsync(payload);
        postId = created.post.id;
      }
      await publish.mutateAsync({ postId, payload });
      toast.success(
        composer.schedule.enabled
          ? 'Scheduled. It will publish even if you close the browser.'
          : 'Sent to your accounts.',
      );
      navigate(`/app/posts?tab=${composer.schedule.enabled ? 'scheduled' : 'all'}`);
    } catch (error) {
      onError(error, 'That post could not be sent.');
    }
  };

  return (
    <>
      <header className="pb-4">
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
          {type.key === 'story'
            ? 'Pick the accounts this story goes to. One image or video, no caption.'
            : `Pick the accounts this ${type.label.toLowerCase()} goes to.`}
        </p>
      </header>

      <div className="grid gap-3 pb-16 lg:grid-cols-[minmax(0,1fr)_360px] lg:items-start">
        <div className="space-y-3">
          <AccountSelector composer={composer} />
          <MediaDropZone composer={composer} postType={type.key} />
          <CaptionEditor composer={composer} postType={type.key} pastCaptions={pastCaptions} />
          <TikTokOptions composer={composer} postType={type.key} />

          {composer.selectedAccounts.length === 0 ? (
            <p className="rounded-card border border-line bg-canvas px-3 py-2.5 text-[12.5px] text-muted">
              Nothing is selected yet.{' '}
              <Link to="/app/connections" className="font-semibold text-rose underline hover:text-rose-hover">
                Connect an account
              </Link>{' '}
              or pick one above.
            </p>
          ) : null}

          <div className="flex justify-end lg:hidden">
            <Button variant="ghost" onClick={saveDraft} loading={save.isPending}>
              Save to drafts
            </Button>
          </div>
        </div>

        <div className="lg:sticky lg:top-4">
          <PreviewPanel
            composer={composer}
            postType={type.key}
            brandName={workspace?.name ?? 'Your brand'}
            publishing={publish.isPending}
            saving={save.isPending}
            onPublish={publishNow}
            onSaveDraft={saveDraft}
          />
          {composer.selectedAccounts.length > 0 ? (
            <p className="mt-2 px-1 text-[11px] leading-snug text-muted">
              Publishing to{' '}
              {composer.selectedAccounts
                .map((account) => `${account.displayName} (${account.platform as PlatformKey})`)
                .join(', ')}
              . Each account publishes on its own; one failing never blocks the others.
            </p>
          ) : null}
        </div>
      </div>
    </>
  );
}
