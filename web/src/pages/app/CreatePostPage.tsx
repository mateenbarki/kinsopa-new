import { Link, useNavigate } from 'react-router-dom';
import { ArrowLeft, Plus } from 'lucide-react';
import { PLATFORM_CAPABILITIES, type PlatformKey } from '@kinsopa/shared';
import { PlatformIcon } from '../../components/brand/PlatformIcon';
import { PlatformMark } from '../../components/PlatformMark';
import { PageHeader } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import { EmptyState } from '../../components/ui/Feedback';
import { POST_TYPES } from '../../lib/postTypes';
import { useWorkspaceState } from '../../lib/workspace';

/**
 * The first step of creating anything: pick the kind of post. The editor opens
 * only once a type is chosen, so it can offer the platforms that support it.
 */
export function CreatePostPage() {
  const { workspaceId } = useWorkspaceState();

  if (!workspaceId) {
    return (
      <EmptyState
        title="Create your first workspace"
        description="Then you can start posting."
        action={
          <Link
            to="/onboarding"
            className="inline-flex h-10 items-center rounded-control bg-rose px-5 text-sm font-semibold text-white hover:bg-rose-hover"
          >
            <Plus className="mr-2 size-4" aria-hidden="true" />
            Set up a workspace
          </Link>
        }
      />
    );
  }

  return (
    <>
      <PageHeader
        title="Create a new post"
        description="Choose what you’re posting. Next you’ll adjust it for each platform and publish everywhere at once."
      />

      <ul className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        {POST_TYPES.map((type) => (
          <li key={type.key}>
            <Link
              to={`/app/compose?type=${type.key}`}
              className="group flex h-full flex-col gap-3 rounded-card border border-line bg-surface p-5 text-left transition duration-200 hover:-translate-y-0.5 hover:border-rose hover:bg-accent-soft hover:shadow-[0_16px_32px_-24px_rgba(31,36,51,0.45)]"
            >
              <span className="flex size-12 items-center justify-center rounded-full bg-soft text-ink transition-colors group-hover:bg-surface group-hover:text-rose">
                <type.icon className="size-6" aria-hidden="true" />
              </span>
              <span className="font-heading text-[17px] font-semibold text-ink">{type.label}</span>
              <span className="text-[13.5px] leading-6 text-muted">{type.description}</span>
              <span className="mt-auto flex flex-wrap items-center gap-2 pt-2">
                {type.livePlatforms.map((platform) => (
                  <PlatformIcon key={platform} platform={platform} size={16} />
                ))}
                <span className="sr-only">
                  Works with{' '}
                  {type.livePlatforms.map((platform) => PLATFORM_CAPABILITIES[platform].label).join(', ')}
                </span>
              </span>
            </Link>
          </li>
        ))}
      </ul>

      <p className="mt-6 text-[13.5px] text-muted">
        <Link to="/app/connections" className="font-semibold text-rose underline hover:text-rose-hover">
          Connect more accounts
        </Link>{' '}
        to reach more people with every post.
      </p>
      <p className="mt-2 text-[12.5px] text-muted">
        LinkedIn, YouTube, Threads and Pinterest are coming soon — they are not offered as publishing
        targets yet.
      </p>
    </>
  );
}
