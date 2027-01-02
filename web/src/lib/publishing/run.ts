/**
 * One publish, from the button to the queue.
 *
 * Nothing leaves the device before this starts, and nothing is uploaded before every
 * file is ready. In order: work out what each destination needs, convert only that,
 * check the result, upload the finished files, then save the post and queue its jobs.
 * From there the server carries on by itself and the page may be closed.
 *
 * Every conversion happens on this device. The server has no way to convert anything, so
 * a file this browser cannot prepare stops the run with an explanation: it is never
 * uploaded in the hope that somebody else can use it. A file that is already stored and
 * needs a conversion is fetched, converted here and stored again beside the original.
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
  planMedia,
  planPublish,
  type LocalCapabilities,
  type MediaFacts,
  type MediaLimitsDTO,
  type PlannedOutput,
  type PlatformKey,
  type PostDTO,
  type PostTypeKey,
  type StoredMediaDTO,
  type VideoProfile,
} from '@kinsopa/shared';
import { ApiClientError } from '../api';
import type { ConvertInput, ConvertedFile } from '../media/convert';
import type { downloadStored, StoredDownload } from '../media/stored';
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
  /** Already stored: used as it is unless an account's platform would refuse it. */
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
  /** What happens once every account's files are stored. */
  then:
    | {
        kind: 'publish';
        /** The request body, once every account's files are known. */
        payload: (media: Record<string, MediaChoice[]>) => PublishPostPayload;
      }
    /** The post exists and keeps its text and its time: only its files are replaced. */
    | {
        kind: 'prepare';
        postId: string;
        /** Account → its target in the post. */
        targets: Record<string, string>;
        /** Targets to send again afterwards, because they had already failed. */
        retry: string[];
      };
}

export interface PublishDependencies {
  request: ApiRequest;
  limits: () => Promise<MediaLimitsDTO>;
  detect: (profile: VideoProfile, facts: MediaFacts) => Promise<LocalCapabilities>;
  convert: (input: ConvertInput) => Promise<ConvertedFile>;
  upload: typeof uploadFile;
  /** Reads what a finished file really is, as the server will. */
  inspect: (file: File, kind: 'image' | 'video') => Promise<MediaFacts>;
  stored: (assetId: string) => Promise<StoredMediaDTO>;
  download: typeof downloadStored;
}

export type FilePhase =
  | 'waiting'
  /** A stored file on its way back to this device. */
  | 'fetching'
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
   * `retry`: the same again may work. `none`: the post, the file or the browser has to
   * change first.
   */
  action: 'retry' | 'none';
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

/** One file, and the accounts that get it or something made from it. */
interface Source {
  fileName: string;
  kind: 'image' | 'video';
  fit: 'crop' | 'pad' | null;
  facts: MediaFacts;
  /** Which of the post's files it is. */
  position: number;
  accounts: PublishInput['accounts'];
  /** On this device already, or stored and only fetched when it has to be converted. */
  from: { file: File } | { assetId: string; url: string };
}

interface WorkItem {
  output: PlannedOutput;
  source: Source;
  file: RunFile;
}

/** Why a file cannot be prepared on this device, and what to do about it. */
class CannotPrepareError extends Error {}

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
  private readonly downloads = new Map<string, StoredDownload>();
  private readonly tickets = new Map<string, UploadTicket>();
  /** What the server found in an uploaded original, where that is more than we knew. */
  private readonly corrected = new Map<number, MediaFacts>();
  /** The server's own limit, asked for when a run starts. */
  private uploadLimit: number | null = null;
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
  start(): Promise<void> {
    if (this.active || this.state.stage === 'registered' || this.state.stage === 'cancelled') {
      return this.active ?? Promise.resolve();
    }
    this.update({ failure: null, stage: 'preparing' });
    this.active = this.work()
      .catch((error: unknown) => {
        if (isAbort(error)) return;
        const action = error instanceof CannotPrepareError ? 'none' : 'retry';
        this.fail(messageOf(error, 'Something went wrong. Try again.'), action);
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
    await this.freeFiles();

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
    if (this.input.media.length > 0) {
      this.uploadLimit = (await this.use.limits()).maxUploadBytes;
      this.controller.signal.throwIfAborted();
    }
    const sources = await this.sources();
    let items = this.plan(sources);
    if (!items) return;
    // The server reads an original more closely than this page does. When it finds that the
    // original will not do after all, it is converted like any other.
    for (;;) {
      await this.everythingIsPossible(items);
      await this.prepare(items);
      this.update({ stage: 'uploading' });
      let changed = false;
      for (const item of items) changed = (await this.upload(item)) || changed;
      if (!changed) break;
      this.update({ stage: 'preparing' });
      items = this.plan(sources);
      if (!items) return;
    }
    this.update({ stage: 'submitting' });
    await this.submit(items);
    if (this.state.stage === 'registered') await this.freeFiles();
  }

  // ── Preparing ─────────────────────────────────────────────────────────────

  /**
   * Every different file of the post. A stored post can hold another version of a file for
   * each account, so one position can have several.
   */
  private async sources(): Promise<Source[]> {
    const { media, accounts } = this.input;
    const sources: Source[] = [];
    for (const [position, entry] of media.entries()) {
      const { fileName, kind } = entry;
      if (entry.source === 'local') {
        const { fit, facts, file } = entry;
        sources.push({ fileName, kind, fit, facts, position, accounts, from: { file } });
        continue;
      }
      const versions = new Map<string, { choice: MediaChoice; accounts: typeof accounts }>();
      for (const account of accounts) {
        const choice = entry.choiceFor(account.id);
        const key = `${choice.assetId}:${choice.fit}`;
        const known = versions.get(key)?.accounts ?? [];
        versions.set(key, { choice, accounts: [...known, account] });
      }
      for (const { choice, accounts: some } of versions.values()) {
        const { facts, url } = await this.use.stored(choice.assetId);
        this.controller.signal.throwIfAborted();
        const from = { assetId: choice.assetId, url };
        sources.push({ fileName, kind, fit: choice.fit, facts, position, accounts: some, from });
      }
    }
    return sources;
  }

  /** The files to end up with. Null when the run cannot go on as it is. */
  private plan(sources: Source[]): WorkItem[] | null {
    const { postType } = this.input;
    const items: WorkItem[] = [];
    for (const [index, source] of sources.entries()) {
      const facts = { ...source.facts, ...this.corrected.get(index), fit: source.fit };
      const plan = planPublish({
        media: [facts],
        destinations: source.accounts,
        postType,
        uploadLimitBytes: this.uploadLimit,
      });
      const refused = plan.blocked[0];
      if (refused) {
        this.fail(
          `${source.fileName} cannot be prepared for ${platformNames([refused.destination.platform])}.`,
          'none',
        );
        return null;
      }
      for (const planned of plan.outputs) {
        const output = { ...planned, sourceIndex: index, key: `${index}${planned.key.slice(1)}` };
        items.push({ output, source: { ...source, facts }, file: this.fileFor(output, source) });
      }
    }
    // A stored file that is used as it is has nothing to show.
    this.update({
      checked: true,
      files: items
        .filter(({ output, source }) => output.profile || 'file' in source.from)
        .map((item) => item.file),
    });
    return items;
  }

  private fileFor(output: PlannedOutput, source: Source): RunFile {
    const before = this.state.files.find((file) => file.key === output.key);
    const ready = this.converted.get(output.key);
    const uploaded = this.tickets.get(output.key)?.done ?? false;
    const sizeBytes = output.profile ? (ready?.blob.size ?? 0) : source.facts.sizeBytes;
    return {
      key: output.key,
      fileName: source.fileName,
      kind: source.kind,
      note: describeOutput(output),
      needsConversion: output.profile !== null,
      phase: uploaded ? 'uploaded' : output.profile && !ready ? 'waiting' : 'ready',
      progress: null,
      sizeBytes,
      sentBytes: uploaded ? sizeBytes : (before?.sentBytes ?? 0),
    };
  }

  /** Asks before starting, so nobody waits for one file to learn another cannot work. */
  private async everythingIsPossible(items: WorkItem[]): Promise<void> {
    for (const item of items) {
      const { profile } = item.output;
      if (profile?.kind !== 'video' || this.converted.has(item.output.key)) continue;
      const capabilities = await this.use.detect(profile, item.source.facts);
      const support = localSupport(profile, item.source.facts, capabilities);
      if (!support.supported) throw this.cannotPrepare(item, support.reason);
    }
  }

  private cannotPrepare({ output, source }: WorkItem, reason: string): CannotPrepareError {
    const where = platformNames(output.reasons.map((entry) => entry.platform));
    const instead =
      source.kind === 'video'
        ? 'Use an up-to-date Chrome, Edge or Safari on a computer, or export the video as an H.264 MP4 with AAC sound and add that.'
        : 'Use an up-to-date Chrome, Edge or Safari on a computer, or export the picture as JPEG and add that.';
    return new CannotPrepareError(
      `${source.fileName} has to be converted for ${where}, and this browser cannot do it. ${reason} Nothing was uploaded. ${instead}`,
    );
  }

  private async prepare(items: WorkItem[]): Promise<void> {
    for (const item of items) {
      const { output, source } = item;
      const { profile, key } = output;
      if (!profile || this.converted.has(key)) continue;
      try {
        const file = await this.fileOf(item);
        this.updateFile(key, { phase: 'converting', progress: null });
        const result = await this.use.convert({
          file,
          facts: source.facts,
          profile,
          signal: this.controller.signal,
          onProgress: (progress) => this.updateFile(key, { progress }),
        });
        try {
          await this.check(item, result.blob);
        } catch (error) {
          await result.dispose();
          throw error;
        }
        this.converted.set(key, result);
        this.updateFile(key, { phase: 'ready', progress: 1, sizeBytes: result.blob.size });
      } catch (error) {
        this.updateFile(key, { phase: 'waiting', progress: null });
        if (isAbort(error)) throw error;
        if (error instanceof UnsupportedConversionError) throw this.cannotPrepare(item, error.message);
        throw new Error(
          `${source.fileName} could not be converted. ${messageOf(error, '')}`.trim(),
          { cause: error },
        );
      }
    }
  }

  /** The file to convert, fetched from storage first when it is not on this device. */
  private async fileOf({ output, source }: WorkItem): Promise<File> {
    if ('file' in source.from) return source.from.file;
    const { assetId, url } = source.from;
    const known = this.downloads.get(assetId);
    if (known) return known.file;
    this.updateFile(output.key, { phase: 'fetching', progress: 0 });
    const { sizeBytes, mimeType } = source.facts;
    const download = await this.use.download({
      url,
      fileName: source.fileName,
      mimeType,
      sizeBytes,
      signal: this.controller.signal,
      onProgress: (received) => this.updateFile(output.key, { progress: received / sizeBytes }),
    });
    this.downloads.set(assetId, download);
    return download.file;
  }

  /**
   * A conversion that reports success is still read back and compared with what every
   * destination asks for, before a byte of it is uploaded.
   */
  private async check({ output, source }: WorkItem, blob: Blob): Promise<void> {
    const file = new File([blob], source.fileName, { type: output.profile!.mime });
    const facts = await this.use.inspect(file, source.kind);
    for (const { platform } of output.destinations) {
      const { postType } = this.input;
      const uploadLimitBytes = this.uploadLimit;
      if (planMedia({ facts, platform, postType, uploadLimitBytes }).action !== 'original') {
        throw new Error(`The result is not what ${platformNames([platform])} takes.`);
      }
    }
  }

  // ── Uploading ─────────────────────────────────────────────────────────────

  /** True when the server found an original to be unfit, so that it has to be converted. */
  private async upload({ output, source }: WorkItem): Promise<boolean> {
    const { key, profile } = output;
    if (!profile && !('file' in source.from)) return false;
    const ticket = this.tickets.get(key) ?? { assetId: null, done: false };
    this.tickets.set(key, ticket);
    if (ticket.done) return false;

    const file = this.converted.get(key)?.blob ?? (source.from as { file: File }).file;
    const mimeType = profile?.mime ?? source.facts.mimeType;
    const fileName = profile
      ? `${source.fileName.replace(/\.[^.]*$/, '')}${EXTENSIONS[mimeType] ?? ''}`
      : source.fileName;
    this.updateFile(key, { phase: 'uploading', sizeBytes: file.size });
    try {
      await this.use.upload({
        request: this.use.request,
        workspaceId: this.input.workspaceId,
        file,
        fileName,
        mimeType,
        kind: source.kind,
        ticket,
        signal: this.controller.signal,
        onProgress: (sentBytes) =>
          this.updateFile(key, {
            sentBytes,
            phase: sentBytes >= file.size ? 'checking' : 'uploading',
          }),
      });
      if (!profile && source.kind === 'video' && (await this.isUnfit({ output, source }, ticket))) return true;
    } catch (error) {
      this.updateFile(key, { phase: 'ready' });
      throw error;
    }
    this.updateFile(key, { phase: 'uploaded', sentBytes: file.size });
    return false;
  }

  private async isUnfit(
    { output, source: { fit } }: Pick<WorkItem, 'output' | 'source'>,
    ticket: UploadTicket,
  ): Promise<boolean> {
    const { facts } = await this.use.stored(ticket.assetId!);
    const { postType } = this.input;
    const fits = output.destinations.every(
      ({ platform }) => planMedia({ facts: { ...facts, fit }, platform, postType }).action === 'original',
    );
    if (fits || this.corrected.has(output.sourceIndex)) return false;
    this.corrected.set(output.sourceIndex, facts);
    this.tickets.delete(output.key);
    const path = `/v1/workspaces/${this.input.workspaceId}/media/${ticket.assetId}`;
    await this.use.request(path, { method: 'DELETE' }).catch(() => undefined);
    return true;
  }

  // ── Handing over ──────────────────────────────────────────────────────────

  private assignments(items: WorkItem[]): Record<string, MediaChoice[]> {
    const { media, accounts } = this.input;
    return Object.fromEntries(
      accounts.map((account) => {
        const choices = media.map((_, position): MediaChoice => {
          const item = items.find(
            ({ output, source }) =>
              source.position === position &&
              output.destinations.some((destination) => destination.id === account.id),
          );
          if (item && !item.output.profile && 'assetId' in item.source.from) {
            return { assetId: item.source.from.assetId, fit: item.source.fit };
          }
          const assetId = item && this.tickets.get(item.output.key)?.assetId;
          if (!assetId) throw new Error('A file is missing for one of the accounts.');
          // A converted file already has its crop or padding.
          return { assetId, fit: item.output.profile ? null : item.source.fit };
        });
        return [account.id, choices];
      }),
    );
  }

  private submit(items: WorkItem[]): Promise<void> {
    const files = this.assignments(items);
    const { then } = this.input;
    return then.kind === 'publish' ? this.publish(then.payload(files)) : this.replace(then, files);
  }

  /** Puts the prepared files into the post that was waiting for them. */
  private async replace(
    { postId, targets, retry }: Extract<PublishInput['then'], { kind: 'prepare' }>,
    files: Record<string, MediaChoice[]>,
  ): Promise<void> {
    const { request } = this.use;
    const base = `/v1/workspaces/${this.input.workspaceId}/posts/${postId}`;
    for (const [accountId, targetId] of Object.entries(targets)) {
      const body = { media: files[accountId] };
      await request(`${base}/targets/${targetId}/media`, { method: 'PUT', body });
    }
    if (retry.length > 0) {
      await request(`${base}/retry`, { method: 'POST', body: { variantIds: retry } });
    }
    this.update({ postId, stage: 'registered' });
  }

  private async publish(body: PublishPostPayload): Promise<void> {
    const { request } = this.use;
    const base = `/v1/workspaces/${this.input.workspaceId}/posts`;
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

  private async freeFiles(): Promise<void> {
    for (const [key, download] of this.downloads) {
      this.downloads.delete(key);
      await download.dispose();
    }
    for (const [key, file] of this.converted) {
      this.converted.delete(key);
      await file.dispose();
    }
  }
}
