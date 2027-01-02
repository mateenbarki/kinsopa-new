/**
 * One publish, from the button to the queue.
 *
 * Nothing leaves the device before this starts, and nothing is uploaded before every
 * file is ready. In order: work out what each destination needs, convert only that,
 * upload the finished files, then save the post and queue its jobs. From there the
 * server carries on by itself and the page may be closed.
 *
 * What has been achieved is kept on the run. Starting it again after a failure reuses
 * finished conversions, continues half-finished uploads and never creates the post
 * twice.
 *
 * It knows nothing about React; the interface subscribes to its state.
 */
import {
  PLATFORM_CAPABILITIES,
  localSupport,
  planPublish,
  serverSupport,
  type LocalCapabilities,
  type MediaFacts,
  type MediaLimitsDTO,
  type PlannedOutput,
  type PlatformKey,
  type PostDTO,
  type PostTypeKey,
  type VideoProfile,
} from '@kinsopa/shared';
import { ApiClientError } from '../api';
import type { ConvertInput, ConvertedFile } from '../media/convert';
import { UnsupportedConversionError } from '../media/worker/messages';
import { isAbort, type ApiRequest, type UploadTicket, type uploadFile } from '../media/upload';
import type { PublishPostPayload } from '../queries';

export type MediaChoice = { assetId: string; fit: 'crop' | 'pad' | null };

export type PublishMedia = {
  fileName: string;
  kind: 'image' | 'video';
  fit: 'crop' | 'pad' | null;
} & (
  | { source: 'local'; file: File; facts: MediaFacts }
  /** Already stored: used as it is and never uploaded again. */
  | { source: 'asset'; choiceFor: (accountId: string) => MediaChoice }
);

export interface PublishInput {
  workspaceId: string;
  /** The draft being published, or null for a new post. */
  postId: string | null;
  postType: PostTypeKey;
  accounts: { id: string; platform: PlatformKey }[];
  media: PublishMedia[];
  scheduled: boolean;
  /** The request body, once every account's files are known. */
  payload: (media: Record<string, MediaChoice[]>) => PublishPostPayload;
}

export interface PublishDependencies {
  request: ApiRequest;
  limits: () => Promise<MediaLimitsDTO>;
  detect: (profile: VideoProfile, facts: MediaFacts) => Promise<LocalCapabilities>;
  convert: (input: ConvertInput) => Promise<ConvertedFile>;
  upload: typeof uploadFile;
}

export type FilePhase =
  | 'waiting'
  | 'converting'
  | 'ready'
  | 'uploading'
  | 'checking'
  | 'uploaded';

export interface RunFile {
  key: string;
  fileName: string;
  kind: 'image' | 'video';
  /** What happens to it and for whom, in the user's words. */
  note: string;
  needsConversion: boolean;
  phase: FilePhase;
  /** Of the conversion, 0–1. Null when it cannot be measured. */
  progress: number | null;
  sizeBytes: number;
  sentBytes: number;
}

export type RunStage = 'preparing' | 'uploading' | 'submitting' | 'registered' | 'cancelled';

export interface RunFailure {
  message: string;
  /**
   * `retry`: the same again may work. `server`: this browser cannot convert a file,
   * but Kinsopa's server can if the user agrees. `none`: the post has to change.
   */
  action: 'retry' | 'server' | 'none';
}

export interface RunState {
  stage: RunStage;
  scheduled: boolean;
  /** Every destination's requirements have been compared with the files. */
  checked: boolean;
  files: RunFile[];
  failure: RunFailure | null;
  postId: string | null;
}

interface WorkItem {
  output: PlannedOutput;
  media: Extract<PublishMedia, { source: 'local' }>;
  file: RunFile;
}

/** "Instagram", "Instagram and TikTok". */
function platformNames(platforms: PlatformKey[]): string {
  const names = [...new Set(platforms)].map((key) => PLATFORM_CAPABILITIES[key].shortLabel);
  return new Intl.ListFormat('en', { type: 'conjunction' }).format(names);
}

/** What a planned file is, for the progress list and the composer's own hint. */
export function describeOutput(output: PlannedOutput): string {
  const { profile } = output;
  if (!profile) return 'Original file';
  const where = platformNames(output.destinations.map((destination) => destination.platform));
  if (profile.kind === 'image') return `JPEG for ${where}`;
  return profile.operation === 'transcode'
    ? `MP4 for ${where}`
    : `Repackaged for ${where}, same quality`;
}

const EXTENSIONS: Record<string, string> = {
  'image/jpeg': '.jpg',
  'video/mp4': '.mp4',
  'video/quicktime': '.mov',
};

const messageOf = (error: unknown, fallback: string): string => {
  if (error instanceof ApiClientError) return error.fields?.[0]?.message ?? error.message;
  return error instanceof Error && error.message ? error.message : fallback;
};

export class PublishRun {
  private state: RunState;
  private readonly listeners = new Set<() => void>();
  private controller = new AbortController();
  private active: Promise<void> | null = null;
  private readonly converted = new Map<string, ConvertedFile>();
  private readonly tickets = new Map<string, UploadTicket>();
  /** Files the user agreed to have converted on the server. */
  private readonly onServer = new Set<number>();
  private pendingServer: number[] = [];
  /** True when the draft exists only because this run made it. */
  private createdPost = false;

  constructor(
    private readonly input: PublishInput,
    private readonly use: PublishDependencies,
  ) {
    this.state = {
      stage: 'preparing',
      scheduled: input.scheduled,
      checked: false,
      files: [],
      failure: null,
      postId: input.postId,
    };
  }

  getState = (): RunState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Runs, or after a failure continues. Resolves when it stops for any reason. */
  start(options: { convertOnServer?: boolean } = {}): Promise<void> {
    if (this.active || this.state.stage === 'registered' || this.state.stage === 'cancelled') {
      return this.active ?? Promise.resolve();
    }
    if (options.convertOnServer) for (const index of this.pendingServer) this.onServer.add(index);
    this.pendingServer = [];
    this.update({ failure: null, stage: 'preparing' });
    this.active = this.work()
      .catch((error: unknown) => {
        if (isAbort(error)) return;
        this.fail(messageOf(error, 'Something went wrong. Try again.'), 'retry');
      })
      .finally(() => {
        this.active = null;
      });
    return this.active;
  }

  /** Once the post is being handed to the server it can no longer be taken back here. */
  get canCancel(): boolean {
    const { stage, failure } = this.state;
    return stage === 'preparing' || stage === 'uploading' || (stage === 'submitting' && !!failure);
  }

  /** Stops, and removes everything this run put anywhere. */
  async cancel(): Promise<void> {
    if (!this.canCancel) return;
    this.update({ stage: 'cancelled', failure: null });
    this.controller.abort();
    await this.active;
    await this.freeConversions();

    const { request } = this.use;
    const base = `/v1/workspaces/${this.input.workspaceId}`;
    // What fails here is an upload no post points at, which the server sweeps.
    if (this.createdPost && this.state.postId) {
      await request(`${base}/posts/${this.state.postId}`, { method: 'DELETE' }).catch(() => undefined);
    }
    for (const { assetId } of this.tickets.values()) {
      if (!assetId) continue;
      await request(`${base}/media/${assetId}`, { method: 'DELETE' }).catch(() => undefined);
    }
  }

  private update(patch: Partial<RunState>): void {
    // A conversion or an upload can still report once after it was stopped.
    if (this.state.stage === 'cancelled') return;
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  private updateFile(key: string, patch: Partial<RunFile>): void {
    this.update({
      files: this.state.files.map((file) => (file.key === key ? { ...file, ...patch } : file)),
    });
  }

  private fail(message: string, action: RunFailure['action']): void {
    this.update({ failure: { message, action } });
  }

  private async work(): Promise<void> {
    const items = await this.plan();
    if (!items) return;
    if (!(await this.prepare(items))) return;
    this.update({ stage: 'uploading' });
    for (const item of items) await this.upload(item);
    this.update({ stage: 'submitting' });
    await this.submit(items);
    await this.freeConversions();
  }

  // ── Preparing ─────────────────────────────────────────────────────────────

  /** The files to end up with. Null when the run cannot go on as it is. */
  private async plan(): Promise<WorkItem[] | null> {
    const { media, accounts, postType } = this.input;
    const local = media.filter((item) => item.source === 'local');
    if (local.length === 0) {
      this.update({ checked: true });
      return [];
    }

    const limits = await this.use.limits();
    this.controller.signal.throwIfAborted();
    const plan = planPublish({
      media: local.map((item) => ({ ...item.facts, fit: item.fit })),
      destinations: accounts,
      postType,
      uploadLimitBytes: limits.maxUploadBytes,
    });
    const refused = plan.blocked[0];
    if (refused) {
      this.fail(
        `${local[refused.sourceIndex]!.fileName} cannot be prepared for ${platformNames([refused.destination.platform])}.`,
        'none',
      );
      return null;
    }

    // A file the server converts is uploaded once, as it is, for everyone.
    const outputs = new Map<string, PlannedOutput>();
    for (const output of plan.outputs) {
      const given = this.onServer.has(output.sourceIndex);
      const key = given ? `${output.sourceIndex}:original` : output.key;
      const known = outputs.get(key);
      outputs.set(key, {
        ...output,
        key,
        profile: given ? null : output.profile,
        destinations: [...(known?.destinations ?? []), ...output.destinations],
      });
    }

    const items = [...outputs.values()].map((output): WorkItem => {
      const source = local[output.sourceIndex]!;
      const before = this.state.files.find((file) => file.key === output.key);
      const ready = this.converted.get(output.key);
      const uploaded = this.tickets.get(output.key)?.done ?? false;
      const sizeBytes = output.profile ? (ready?.blob.size ?? 0) : source.file.size;
      return {
        output,
        media: source,
        file: {
          key: output.key,
          fileName: source.fileName,
          kind: source.kind,
          note: this.onServer.has(output.sourceIndex)
            ? 'Original file, converted by Kinsopa’s server'
            : describeOutput(output),
          needsConversion: output.profile !== null,
          phase: uploaded ? 'uploaded' : output.profile && !ready ? 'waiting' : 'ready',
          progress: null,
          sizeBytes,
          sentBytes: uploaded ? sizeBytes : (before?.sentBytes ?? 0),
        },
      };
    });
    this.update({ checked: true, files: items.map((item) => item.file) });
    return (await this.everythingIsPossible(items, limits)) ? items : null;
  }

  /** Asks before starting, so nobody waits for one file to learn another cannot work. */
  private async everythingIsPossible(items: WorkItem[], limits: MediaLimitsDTO): Promise<boolean> {
    for (const { output, media } of items) {
      const { profile } = output;
      if (profile?.kind !== 'video' || this.converted.has(output.key)) continue;
      // Copying streams needs no codec; the question is only worth asking otherwise.
      const capabilities = await this.use.detect(profile, media.facts);
      const support = localSupport(profile, media.facts, capabilities);
      if (!support.supported) {
        this.offerServer({ output, media }, support.reason, limits);
        return false;
      }
    }
    return true;
  }

  private offerServer(
    { output, media }: Pick<WorkItem, 'output' | 'media'>,
    reason: string,
    limits: MediaLimitsDTO,
  ): void {
    const where = platformNames(output.reasons.map((entry) => entry.platform));
    const server: ReturnType<typeof serverSupport> =
      media.file.size > limits.maxUploadBytes
        ? { supported: false, reason: 'The original is too large to upload.' }
        : serverSupport(output.profile!, media.facts, limits.serverRender);
    const intro = `${media.fileName} has to be converted for ${where}. ${reason}`;
    if (server.supported) {
      this.pendingServer = [output.sourceIndex];
      this.fail(`${intro} Kinsopa’s server can convert it instead, which takes longer.`, 'server');
    } else {
      this.fail(
        `${intro} ${server.reason} Use Chrome, Edge or Safari on a computer, or export the file in the format the platform takes.`,
        'none',
      );
    }
  }

  private async prepare(items: WorkItem[]): Promise<boolean> {
    for (const item of items) {
      const { output, media } = item;
      if (!output.profile || this.converted.has(output.key)) continue;
      this.updateFile(output.key, { phase: 'converting', progress: null });
      try {
        const result = await this.use.convert({
          file: media.file,
          facts: media.facts,
          profile: output.profile,
          signal: this.controller.signal,
          onProgress: (progress) => this.updateFile(output.key, { progress }),
        });
        this.converted.set(output.key, result);
        this.updateFile(output.key, {
          phase: 'ready',
          progress: 1,
          sizeBytes: result.blob.size,
        });
      } catch (error) {
        this.updateFile(output.key, { phase: 'waiting', progress: null });
        if (isAbort(error)) throw error;
        if (error instanceof UnsupportedConversionError) {
          this.offerServer(item, error.message, await this.use.limits());
          return false;
        }
        throw new Error(
          `${media.fileName} could not be converted. ${messageOf(error, '')}`.trim(),
          { cause: error },
        );
      }
    }
    return true;
  }

  // ── Uploading ─────────────────────────────────────────────────────────────

  private async upload({ output, media }: WorkItem): Promise<void> {
    const ticket = this.tickets.get(output.key) ?? { assetId: null, done: false };
    this.tickets.set(output.key, ticket);
    if (ticket.done) return;

    const file = this.converted.get(output.key)?.blob ?? media.file;
    const mimeType = output.profile?.mime ?? media.facts.mimeType;
    const fileName = output.profile
      ? `${media.fileName.replace(/\.[^.]*$/, '')}${EXTENSIONS[mimeType] ?? ''}`
      : media.fileName;
    this.updateFile(output.key, { phase: 'uploading', sizeBytes: file.size });
    try {
      await this.use.upload({
        request: this.use.request,
        workspaceId: this.input.workspaceId,
        file,
        fileName,
        mimeType,
        kind: media.kind,
        ticket,
        signal: this.controller.signal,
        onProgress: (sentBytes) =>
          this.updateFile(output.key, {
            sentBytes,
            phase: sentBytes >= file.size ? 'checking' : 'uploading',
          }),
      });
    } catch (error) {
      this.updateFile(output.key, { phase: 'ready' });
      throw error;
    }
    this.updateFile(output.key, { phase: 'uploaded', sentBytes: file.size });
  }

  // ── Handing over ──────────────────────────────────────────────────────────

  private assignments(items: WorkItem[]): Record<string, MediaChoice[]> {
    const { media, accounts } = this.input;
    return Object.fromEntries(
      accounts.map((account) => {
        let localIndex = -1;
        const choices = media.map((entry): MediaChoice => {
          if (entry.source === 'asset') return entry.choiceFor(account.id);
          localIndex += 1;
          const item = items.find(
            ({ output }) =>
              output.sourceIndex === localIndex &&
              output.destinations.some((destination) => destination.id === account.id),
          );
          const assetId = item && this.tickets.get(item.output.key)?.assetId;
          if (!assetId) throw new Error('A file is missing for one of the accounts.');
          // A converted file already has its crop or padding.
          return { assetId, fit: item.output.profile ? null : entry.fit };
        });
        return [account.id, choices];
      }),
    );
  }

  private async submit(items: WorkItem[]): Promise<void> {
    const { request } = this.use;
    const base = `/v1/workspaces/${this.input.workspaceId}/posts`;
    const body = this.input.payload(this.assignments(items));

    if (!this.state.postId) {
      const { post } = await request<{ post: PostDTO }>(base, { method: 'POST', body });
      this.createdPost = true;
      this.update({ postId: post.id });
    }
    const postId = this.state.postId!;
    try {
      await request(`${base}/${postId}/publish`, { method: 'POST', body });
    } catch (error) {
      // No answer does not mean nothing happened: the post itself knows.
      if (!(await this.isRegistered(`${base}/${postId}`))) {
        if (error instanceof ApiClientError && error.status === 422) {
          this.fail(messageOf(error, 'This post cannot be published yet.'), 'none');
          return;
        }
        throw error;
      }
    }
    this.update({ stage: 'registered' });
  }

  private async isRegistered(path: string): Promise<boolean> {
    try {
      const { post } = await this.use.request<{ post: PostDTO }>(path);
      return post.status !== 'draft';
    } catch {
      return false;
    }
  }

  private async freeConversions(): Promise<void> {
    for (const [key, file] of this.converted) {
      this.converted.delete(key);
      await file.dispose();
    }
  }
}
