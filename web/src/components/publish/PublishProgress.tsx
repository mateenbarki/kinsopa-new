import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  Check,
  ChevronUp,
  Circle,
  ExternalLink,
  Loader2,
  ShieldCheck,
  X,
} from 'lucide-react';
import { formatBytes, type PostDTO } from '@kinsopa/shared';
import { errorMessage } from '../../lib/errors';
import { useRetryTargets } from '../../lib/queries';
import {
  progressView,
  type DestinationProgress,
  type DestinationState,
  type ProgressStep,
  type ProgressView,
} from '../../lib/publishing/progress';
import type { RunFile, RunState } from '../../lib/publishing/run';
import { PlatformIcon } from '../brand/PlatformIcon';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { InfoNote } from '../ui/Feedback';
import { useToast } from '../ui/Toast';

interface PublishProgressProps {
  run: RunState | null;
  post: PostDTO | null;
  workspaceId: string | null;
  /** The tab that was preparing the last post was closed before it finished. */
  interrupted: boolean;
  expanded: boolean;
  canCancel: boolean;
  onExpand: () => void;
  onMinimise: () => void;
  onDismiss: () => void;
  onCancel: () => void;
  onRetry: () => void;
  /** Starts preparing failed targets' stored files here. False when none needs it. */
  onPrepare: (post: PostDTO) => boolean;
}

/**
 * The publish in front of the user: a dialog with every stage, or a small card in the
 * corner while they do something else.
 */
export function PublishProgress(props: PublishProgressProps) {
  const { run, post, interrupted, expanded } = props;
  if (interrupted) {
    return (
      <Corner onClose={props.onDismiss}>
        <p className="text-[13px] font-semibold text-ink">Your last post was not sent</p>
        <p className="mt-0.5 text-[12px] leading-snug text-muted">
          The page was closed before its files were uploaded. Nothing was published. Create the
          post again to send it.
        </p>
      </Corner>
    );
  }
  if (!run && !post) return null;

  const view = progressView(run, post);
  return expanded ? <Details {...props} view={view} /> : <Minimised {...props} view={view} />;
}

function Corner({ children, onClose }: { children: React.ReactNode; onClose?: () => void }) {
  return (
    <section
      aria-label="Publishing status"
      className="fixed inset-x-3 bottom-24 z-40 flex items-start gap-2 rounded-card border border-line bg-surface p-3.5 shadow-[0_18px_50px_-12px_rgba(23,33,29,0.28)] sm:inset-x-auto sm:right-5 sm:w-[340px] lg:bottom-5"
    >
      <div className="min-w-0 flex-1">{children}</div>
      {onClose ? (
        <button
          type="button"
          onClick={onClose}
          aria-label="Dismiss"
          className="rounded-control p-1 text-muted hover:bg-canvas hover:text-ink"
        >
          <X className="size-4" aria-hidden="true" />
        </button>
      ) : null}
    </section>
  );
}

function Minimised({
  view,
  run,
  onExpand,
  onDismiss,
}: PublishProgressProps & { view: ProgressView }) {
  const stopped = Boolean(run?.failure);
  return (
    <Corner {...(view.finished ? { onClose: onDismiss } : {})}>
      <button type="button" onClick={onExpand} className="block w-full text-left">
        <span className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-[13px] font-semibold text-ink">
            {view.title}
          </span>
          <ChevronUp className="size-4 shrink-0 text-muted" aria-hidden="true" />
        </span>
        <span
          className={`mt-0.5 block truncate text-[12px] ${stopped ? 'text-[#a3231f]' : 'text-muted'}`}
        >
          {stopped ? run!.failure!.message : view.status}
        </span>
      </button>
      {view.finished || stopped ? null : (
        <div className="mt-2">
          <Bar view={view} />
        </div>
      )}
    </Corner>
  );
}

function Bar({ view }: { view: ProgressView }) {
  const percent = view.value === null ? null : Math.round(view.value * 100);
  const colour = view.failedCount > 0 && view.finished ? 'bg-[#a3231f]' : 'bg-rose';
  return (
    <div
      role="progressbar"
      aria-label={view.status}
      aria-valuemin={0}
      aria-valuemax={100}
      {...(percent === null ? {} : { 'aria-valuenow': percent })}
      className="h-2 overflow-hidden rounded-full bg-line"
    >
      {percent === null ? (
        <div key="unknown" className="progress-unknown h-full w-1/3 rounded-full bg-rose" />
      ) : (
        <div
          key="known"
          className={`h-full rounded-full ${colour} transition-[width] duration-300 ease-out`}
          style={{ width: `${percent}%` }}
        />
      )}
    </div>
  );
}

const STEP_ICONS = {
  waiting: <Circle className="size-4 text-line" aria-hidden="true" />,
  working: <Loader2 className="size-4 animate-spin text-rose" aria-hidden="true" />,
  done: <Check className="size-4 text-deep-green" aria-hidden="true" />,
  failed: <AlertTriangle className="size-4 text-[#a3231f]" aria-hidden="true" />,
} as const;
const STEP_WORDS = { waiting: 'waiting', working: 'in progress', done: 'done', failed: 'stopped' };

function Step({ step, children }: { step: ProgressStep; children?: React.ReactNode }) {
  return (
    <li className="flex gap-2.5">
      <span className="mt-0.5 shrink-0">{STEP_ICONS[step.state]}</span>
      <div className="min-w-0 flex-1">
        <p className={`text-[13px] ${step.state === 'waiting' ? 'text-muted' : 'font-medium text-ink'}`}>
          {step.label}
          <span className="sr-only">, {STEP_WORDS[step.state]}</span>
        </p>
        {children}
      </div>
    </li>
  );
}

function FileLine({ file, showUpload }: { file: RunFile; showUpload: boolean }) {
  const measure = ((): string => {
    if (!showUpload) {
      if (!file.needsConversion) return 'Ready';
      if (file.phase === 'waiting') return 'Waiting';
      if (file.phase === 'fetching') return `Fetching ${Math.round((file.progress ?? 0) * 100)}%`;
      if (file.phase !== 'converting') return 'Converted';
      return file.progress === null ? 'Converting…' : `${Math.round(file.progress * 100)}%`;
    }
    if (file.phase === 'uploaded') return `${formatBytes(file.sizeBytes)} uploaded`;
    if (file.phase === 'checking') return 'Checking…';
    if (file.phase === 'uploading' || file.sentBytes > 0) {
      return `${formatBytes(file.sentBytes)} of ${formatBytes(file.sizeBytes)}`;
    }
    return 'Waiting';
  })();
  return (
    <li className="flex items-baseline gap-3 text-[12px] text-muted">
      <span className="min-w-0 flex-1 truncate">
        <span className="text-ink">{file.fileName}</span> · {file.note}
      </span>
      <span className="shrink-0 tabular-nums">{measure}</span>
    </li>
  );
}

const DESTINATION_TONES: Record<DestinationState, string> = {
  scheduled: 'text-muted',
  waiting: 'text-muted',
  publishing: 'text-deep-pink',
  processing: 'text-deep-pink',
  retrying: 'text-[#6b5320]',
  published: 'text-deep-green',
  failed: 'text-[#a3231f]',
  review: 'text-[#6b5320]',
};

function DestinationLine({ entry }: { entry: DestinationProgress }) {
  const moving = entry.state === 'publishing' || entry.state === 'processing';
  return (
    <li className="py-1.5">
      <div className="flex items-center gap-2 text-[13px]">
        {entry.platform ? <PlatformIcon platform={entry.platform} size={16} /> : null}
        <span className="min-w-0 flex-1 truncate text-ink">{entry.name}</span>
        {entry.url ? (
          <a
            href={entry.url}
            target="_blank"
            rel="noreferrer noopener"
            className="inline-flex items-center gap-1 text-[12px] font-semibold text-rose hover:text-rose-hover"
          >
            View
            <ExternalLink className="size-3" aria-hidden="true" />
          </a>
        ) : null}
        <span
          className={`inline-flex shrink-0 items-center gap-1 text-[12px] font-medium ${DESTINATION_TONES[entry.state]}`}
        >
          {moving ? <Loader2 className="size-3 animate-spin" aria-hidden="true" /> : null}
          {entry.label}
        </span>
      </div>
      {entry.detail ? (
        <p className="mt-0.5 pl-6 text-[12px] leading-snug text-muted">{entry.detail}</p>
      ) : null}
    </li>
  );
}

function Details({
  run,
  post,
  workspaceId,
  view,
  canCancel,
  onMinimise,
  onDismiss,
  onCancel,
  onRetry,
  onPrepare,
}: PublishProgressProps & { view: ProgressView }) {
  const navigate = useNavigate();
  const toast = useToast();
  const retryTargets = useRetryTargets(workspaceId);
  const failure = run?.failure ?? null;
  const percent = view.value === null ? null : Math.round(view.value * 100);

  const retryFailed = () => {
    if (onPrepare(post!)) return;
    retryTargets.mutate(
      { postId: post!.id },
      { onError: (error) => toast.error(errorMessage(error, 'That retry did not start.')) },
    );
  };

  return (
    <Dialog
      open
      onClose={view.finished ? onDismiss : onMinimise}
      title={view.title}
      footer={
        <>
          {canCancel && !view.safeToClose ? (
            <Button variant="ghost" onClick={onCancel}>
              {failure ? 'Back to editing' : 'Cancel'}
            </Button>
          ) : null}
          {failure?.action === 'retry' ? <Button onClick={onRetry}>Try again</Button> : null}
          {view.failedCount > 0 && view.finished ? (
            <Button variant="secondary" onClick={retryFailed} loading={retryTargets.isPending}>
              Retry failed
            </Button>
          ) : null}
          {view.finished ? (
            <Button
              onClick={() => {
                onDismiss();
                navigate('/app/posts');
              }}
            >
              See your posts
            </Button>
          ) : null}
          {!view.finished && !failure ? (
            <Button variant="secondary" onClick={onMinimise}>
              Continue in the background
            </Button>
          ) : null}
        </>
      }
    >
      <div className="space-y-4">
        <div>
          <div className="mb-2 flex items-baseline justify-between gap-3">
            <p className="text-[13px] text-muted" role="status">
              {view.status}
            </p>
            {percent !== null && !view.finished ? (
              <span className="shrink-0 text-[13px] font-semibold tabular-nums text-ink">
                {percent}%
              </span>
            ) : null}
          </div>
          {failure ? null : <Bar view={view} />}
        </div>

        {failure ? (
          <p
            role="alert"
            className="rounded-input border border-[#f0c9c7] bg-[#fdf4f3] px-3.5 py-2.5 text-[13px] leading-snug text-[#7d1c19]"
          >
            {failure.message}
          </p>
        ) : null}

        <ol className="space-y-2.5">
          {view.steps.map((step) => (
            <Step key={step.key} step={step}>
              {(step.key === 'prepared' && step.state !== 'done') ||
              (step.key === 'uploaded' && step.state !== 'waiting') ? (
                <ul className="mt-1 space-y-0.5">
                  {run?.files.map((file) => (
                    <FileLine key={file.key} file={file} showUpload={step.key === 'uploaded'} />
                  ))}
                </ul>
              ) : null}
              {step.key === 'published' && view.destinations.length > 0 ? (
                <ul className="mt-1 divide-y divide-line">
                  {view.destinations.map((entry) => (
                    <DestinationLine key={entry.id} entry={entry} />
                  ))}
                </ul>
              ) : null}
            </Step>
          ))}
        </ol>

        {view.finished ? null : view.safeToClose ? (
          <InfoNote tone="success">
            <span className="flex items-start gap-2">
              <ShieldCheck className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              Kinsopa has everything it needs. You can close this page; publishing continues.
            </span>
          </InfoNote>
        ) : (
          <InfoNote>
            Keep this tab open. Your files are still on this device, and closing it now stops the
            post.
          </InfoNote>
        )}
      </div>
    </Dialog>
  );
}
