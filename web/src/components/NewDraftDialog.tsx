import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Dialog } from './ui/Dialog';
import { Button } from './ui/Button';
import { TextArea } from './ui/Field';
import { InfoNote } from './ui/Feedback';
import { useToast } from './ui/Toast';
import { useCreatePost } from '../lib/queries';
import { ApiClientError } from '../lib/api';

export function NewDraftDialog({
  open,
  onClose,
  workspaceId,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  workspaceId: string | null;
  onCreated?: () => void;
}) {
  const [body, setBody] = useState('');
  const createPost = useCreatePost(workspaceId);
  const toast = useToast();
  const navigate = useNavigate();

  const submit = () => {
    if (!workspaceId) return;
    createPost.mutate(
      { body: body.trim() },
      {
        onSuccess: () => {
          toast.success('Draft saved. Nothing was published.');
          setBody('');
          onCreated?.();
          onClose();
          navigate('/app/posts?tab=drafts');
        },
        onError: (error) => {
          toast.error(
            error instanceof ApiClientError ? error.message : 'The draft could not be saved.',
          );
        },
      },
    );
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="New draft"
      description="Write the text now. The full composer — media, per-platform versions and publishing — arrives in the next phase."
      busy={createPost.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={createPost.isPending}>
            Cancel
          </Button>
          <Button
            onClick={submit}
            loading={createPost.isPending}
            disabled={!workspaceId || body.trim().length === 0}
          >
            Save draft
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <TextArea
          label="Post text"
          value={body}
          onChange={(event) => setBody(event.target.value)}
          placeholder="What do you want to say?"
          rows={6}
          maxLength={63206}
          hint={`${body.length.toLocaleString()} characters. Each platform's limit is checked when you publish.`}
          autoFocus
        />
        <InfoNote>
          Drafts save text and settings only. Media is never stored by Kinsopa — it passes through
          to the platforms and is deleted.
        </InfoNote>
        {!workspaceId ? (
          <InfoNote tone="warning">Create a workspace before saving a draft.</InfoNote>
        ) : null}
      </div>
    </Dialog>
  );
}
