/**
 * Turns the state of a publish into what the progress interface says.
 *
 * Every number here is measured: bytes that left the browser, the share of a video
 * the encoder has finished, destinations that are done. Where nothing can be measured
 * the value is null and the bar only shows that something is happening.
 */
import { PLATFORM_CAPABILITIES, type PlatformKey, type PostDTO } from '@kinsopa/shared';
import type { RunState } from './run';

export type StepState = 'waiting' | 'working' | 'done' | 'failed';

export interface ProgressStep {
  key: 'checked' | 'prepared' | 'uploaded' | 'published';
  label: string;
  state: StepState;
}

export type DestinationState =
  | 'scheduled'
  | 'waiting'
  | 'publishing'
  | 'processing'
  | 'retrying'
  | 'published'
  | 'failed'
  | 'review';

export interface DestinationProgress {
  id: string;
  platform: PlatformKey | null;
  name: string;
  state: DestinationState;
  label: string;
  detail: string | null;
  url: string | null;
}

export interface ProgressView {
  title: string;
  status: string;
  /** 0–1 of the stage named in `status`, or null when it cannot be measured. */
  value: number | null;
  steps: ProgressStep[];
  destinations: DestinationProgress[];
  /** The server has everything: closing the page changes nothing any more. */
  safeToClose: boolean;
  finished: boolean;
  failedCount: number;
}

const DESTINATION_LABELS: Record<DestinationState, string> = {
  scheduled: 'Scheduled',
  waiting: 'Waiting',
  publishing: 'Publishing',
  processing: 'Processing',
  retrying: 'Retrying soon',
  published: 'Published',
  failed: 'Failed',
  review: 'Needs a look',
};

export function destinationsOf(post: PostDTO, now = Date.now()): DestinationProgress[] {
  const later = post.scheduledAt !== null && Date.parse(post.scheduledAt) > now;
  return post.variants
    .filter((variant) => !variant.isOriginal)
    .map((variant) => {
      const platform = variant.platform as PlatformKey | null;
      const state = ((): DestinationState => {
        switch (variant.status) {
          case 'published':
            return 'published';
          case 'failed':
            return 'failed';
          case 'needs_review':
            return 'review';
          case 'publishing':
            return 'publishing';
          case 'processing':
            return 'processing';
          default:
            // Back in the queue after an attempt that failed for the moment.
            if (variant.attempts > 0 && variant.errorMessage) return 'retrying';
            return later ? 'scheduled' : 'waiting';
        }
      })();
      const explained = state === 'failed' || state === 'review' || state === 'retrying';
      return {
        id: variant.id,
        platform,
        name:
          variant.accountName ?? (platform ? PLATFORM_CAPABILITIES[platform].label : 'Account'),
        state,
        label:
          state === 'processing' && platform
            ? `Processing at ${PLATFORM_CAPABILITIES[platform].shortLabel}`
            : DESTINATION_LABELS[state],
        detail: explained ? variant.errorMessage : null,
        url: variant.remoteUrl,
      };
    });
}

/** How far the files are: finished ones count whole, the current one by its measure. */
function preparedShare(run: RunState): number | null {
  const conversions = run.files.filter((file) => file.needsConversion);
  const current = conversions.find((file) => file.phase === 'converting' || file.phase === 'fetching');
  if (!run.checked || (current && current.progress === null)) return null;
  if (conversions.length === 0) return null;
  const done = conversions.filter((file) => !['waiting', 'fetching', 'converting'].includes(file.phase)).length;
  return (done + (current?.phase === 'converting' ? (current.progress ?? 0) : 0)) / conversions.length;
}

function uploadedShare(run: RunState): number | null {
  const total = run.files.reduce((sum, file) => sum + file.sizeBytes, 0);
  const sent = run.files.reduce((sum, file) => sum + file.sentBytes, 0);
  // All bytes are out, but storage is still checking the file: not finished.
  const checking = run.files.some((file) => file.phase === 'checking');
  if (total === 0 || (checking && sent >= total)) return null;
  return sent / total;
}

export function progressView(run: RunState | null, post: PostDTO | null): ProgressView {
  const destinations = post ? destinationsOf(post) : [];
  const registered = post !== null || run?.stage === 'registered';
  const scheduled = run?.scheduled ?? post?.scheduledAt != null;
  const waitsForItsTime = destinations.some((entry) => entry.state === 'scheduled');
  const over = (entry: DestinationProgress) =>
    entry.state === 'published' || entry.state === 'failed' || entry.state === 'review';
  const finished = destinations.length > 0 && (waitsForItsTime || destinations.every(over));
  const failedCount = destinations.filter(
    (entry) => entry.state === 'failed' || entry.state === 'review',
  ).length;
  const publishedCount = destinations.filter((entry) => entry.state === 'published').length;

  const order = ['preparing', 'uploading', 'submitting', 'registered'] as const;
  const at = registered ? 3 : order.indexOf((run?.stage ?? 'preparing') as (typeof order)[number]);
  const failed = Boolean(run?.failure);
  const stateAt = (index: number): StepState =>
    at > index ? 'done' : at < index ? 'waiting' : failed ? 'failed' : 'working';

  const hasFiles = (run?.files.length ?? 0) > 0;
  const converts = run?.files.some((file) => file.needsConversion) ?? false;
  const steps: ProgressStep[] = [];
  if (run && hasFiles) {
    steps.push(
      {
        key: 'checked',
        label: 'Media compatibility checked',
        state: run.checked ? 'done' : stateAt(0),
      },
      {
        key: 'prepared',
        label:
          run.checked && !converts
            ? 'No conversion needed: original files are used'
            : 'Preparing media for publishing',
        state: stateAt(0),
      },
      { key: 'uploaded', label: 'Uploading to secure storage', state: stateAt(1) },
    );
  }
  steps.push({
    key: 'published',
    label: scheduled ? 'Scheduling for selected accounts' : 'Publishing to selected accounts',
    state: registered
      ? finished
        ? failedCount > 0
          ? 'failed'
          : 'done'
        : 'working'
      : at === 2
        ? stateAt(2)
        : 'waiting',
  });

  const title = ((): string => {
    if (waitsForItsTime) return 'Your post is scheduled';
    if (finished && failedCount === 0) return 'Your post is published';
    if (finished) return publishedCount > 0 ? 'Partly published' : 'Not published';
    return scheduled && !registered ? 'Scheduling your post' : 'Publishing your post';
  })();

  const status = ((): string => {
    if (waitsForItsTime) return 'It goes out on time, even with this page closed.';
    if (finished) {
      return failedCount === 0
        ? 'Live on every selected account.'
        : `${publishedCount} of ${destinations.length} published.`;
    }
    if (registered) {
      return destinations.length > 1
        ? `Publishing to your accounts: ${publishedCount} of ${destinations.length} published`
        : 'Publishing to your account…';
    }
    if (failed) return 'Stopped. Nothing has been published.';
    if (run?.stage === 'uploading') {
      // Everything has left the device and only the last check is still open.
      return uploadedShare(run) === null
        ? 'Checking the uploaded files…'
        : 'Uploading to secure storage…';
    }
    if (run?.stage === 'submitting') return 'Handing your post over…';
    if (run?.files.some((file) => file.phase === 'fetching')) return 'Fetching your stored file…';
    return run?.checked === false ? 'Checking your media…' : 'Converting on this device…';
  })();

  let value: number | null = null;
  if (run && !registered && !failed) {
    if (run.stage === 'preparing') value = preparedShare(run);
    if (run.stage === 'uploading') value = uploadedShare(run);
  } else if (finished) {
    value = 1;
  } else if (destinations.some(over)) {
    value = destinations.filter(over).length / destinations.length;
  }

  return {
    title,
    status,
    value,
    steps,
    destinations,
    safeToClose: registered,
    finished,
    failedCount,
  };
}
