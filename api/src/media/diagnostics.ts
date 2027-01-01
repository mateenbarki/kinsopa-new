/**
 * Diagnostic logging for the upload pipeline.
 *
 * One upload spans several HTTP requests: the session, one PUT per part, and the
 * completion. The asset id exists in all of them, so it is the `uploadId` of
 * every line. (S3's own multipart upload id is a different thing, never logged.)
 *
 * The scope travels in an AsyncLocalStorage, so the R2 store can report each
 * request it makes without every signature in between carrying a logger.
 *
 * Totals are kept in this process. A restart, or a second instance serving some
 * of the parts, makes them partial, and the summary says so in
 * `coversWholeUpload`.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import type { FastifyBaseLogger } from 'fastify';
import type { R2Config } from '../env.js';
import { ApiError, toApiError } from '../lib/errors.js';
import { describeError, describeR2Error } from './r2-errors.js';

type Level = 'info' | 'warn' | 'error';
export type DiagnosticLogger = Pick<FastifyBaseLogger, Level>;
export type Phase = 'validation' | 'upload' | 'retrieval' | 'verification' | 'cleanup';
export type UploadStep = 'session' | 'part' | 'complete';

/** `billing` follows Cloudflare's R2 pricing page: deletes and aborts are free. */
const OPERATIONS = {
  PutObject: { event: 'put_object', phase: 'upload', billing: 'classA' },
  CreateMultipartUpload: { event: 'create_multipart_upload', phase: 'upload', billing: 'classA' },
  UploadPart: { event: 'upload_part', phase: 'upload', billing: 'classA' },
  CompleteMultipartUpload: { event: 'complete_multipart_upload', phase: 'upload', billing: 'classA' },
  GetObject: { event: 'get_object', phase: 'retrieval', billing: 'classB' },
  DeleteObject: { event: 'delete_object', phase: 'cleanup', billing: 'free' },
  AbortMultipartUpload: { event: 'abort_multipart_upload', phase: 'cleanup', billing: 'free' },
} as const satisfies Record<
  string,
  { event: string; phase: Phase; billing: 'classA' | 'classB' | 'free' }
>;

export type R2Operation = keyof typeof OPERATIONS;

interface OperationCount {
  attempted: number;
  succeeded: number;
  failed: number;
  /** HTTP requests on the wire, retries included: what Cloudflare can count. */
  httpRequests: number;
}

/** The R2 operations of one upload, or of one diagnostic run. */
export class OperationTally {
  private readonly counts = new Map<R2Operation, OperationCount>();

  record(operation: R2Operation, ok: boolean, httpRequests: number): void {
    const count = this.counts.get(operation) ?? {
      attempted: 0,
      succeeded: 0,
      failed: 0,
      httpRequests: 0,
    };
    count.attempted += 1;
    count[ok ? 'succeeded' : 'failed'] += 1;
    count.httpRequests += httpRequests;
    this.counts.set(operation, count);
  }

  summary() {
    const totals = {
      r2OperationsAttempted: 0,
      r2OperationsSucceeded: 0,
      r2OperationsFailed: 0,
      r2HttpRequests: 0,
      retryCount: 0,
      classARequests: 0,
      classBRequests: 0,
      freeRequests: 0,
    };
    for (const [operation, count] of this.counts) {
      totals.r2OperationsAttempted += count.attempted;
      totals.r2OperationsSucceeded += count.succeeded;
      totals.r2OperationsFailed += count.failed;
      totals.r2HttpRequests += count.httpRequests;
      totals.retryCount += Math.max(0, count.httpRequests - count.attempted);
      totals[`${OPERATIONS[operation].billing}Requests`] += count.httpRequests;
    }
    return { ...totals, operations: Object.fromEntries(this.counts) };
  }
}

interface Scope {
  log: DiagnosticLogger;
  /** Present on every line: the ids, and the file's details once they are known. */
  fields: Record<string, unknown>;
  tally: OperationTally;
  phase: Phase;
}

/** One HTTP request to R2 can be several on the wire; this counts them. */
interface Call {
  operation: R2Operation;
  httpRequests: number;
  lastError?: unknown;
}

const scopes = new AsyncLocalStorage<Scope>();
const calls = new AsyncLocalStorage<Call>();
/** Which operation threw an error, so a later cleanup failure cannot take the blame. */
const failedBy = new WeakMap<object, R2Operation>();

let fallbackLog: DiagnosticLogger | null = null;

/** Where R2 failures outside an upload (publishing, the sweep) are reported. */
export function setDiagnosticLogger(log: DiagnosticLogger): void {
  fallbackLog = log;
}

const since = (startedAt: number): number => Math.round(performance.now() - startedAt);

function write(log: DiagnosticLogger, level: Level, event: string, fields: object): void {
  log[level]({ event, ...fields }, event);
}

/** Emits one event in the current upload, or nothing when there is none. */
export function diagnosticEvent(event: string, fields: object = {}, level: Level = 'info'): void {
  const scope = scopes.getStore();
  if (scope) write(scope.log, level, event, { ...scope.fields, ...fields });
}

export function setPhase(phase: Phase): void {
  const scope = scopes.getStore();
  if (scope) scope.phase = phase;
}

export function runInScope<T>(
  input: { log: DiagnosticLogger; fields: Record<string, unknown>; tally: OperationTally },
  work: () => Promise<T>,
): Promise<T> {
  return scopes.run({ ...input, phase: 'upload' }, work);
}

/** Runs one S3 command and reports how it went. The original error is rethrown as is. */
export async function r2Operation<T>(
  operation: R2Operation,
  details: { bucket: string; objectKey: string; partNumber?: number; transferBytes?: number },
  send: () => Promise<T>,
): Promise<T> {
  const scope = scopes.getStore();
  const { event, phase } = OPERATIONS[operation];
  const call: Call = { operation, httpRequests: 0 };
  const fields = { ...scope?.fields, operation, phase, ...details };
  const startedAt = performance.now();
  if (scope) {
    if (phase !== 'cleanup') scope.phase = phase;
    write(scope.log, 'info', `r2.${event}_started`, fields);
  }

  const outcome = () => ({
    elapsedMs: since(startedAt),
    httpRequests: call.httpRequests,
    retries: Math.max(0, call.httpRequests - 1),
  });

  try {
    const result = await calls.run(call, send);
    scope?.tally.record(operation, true, call.httpRequests);
    if (scope) {
      const metadata = (
        result as { $metadata?: { httpStatusCode?: number; requestId?: string } } | undefined
      )?.$metadata;
      write(scope.log, 'info', `r2.${event}_succeeded`, {
        ...fields,
        ...outcome(),
        httpStatusCode: metadata?.httpStatusCode,
        awsRequestId: metadata?.requestId,
      });
    }
    return result;
  } catch (error) {
    scope?.tally.record(operation, false, call.httpRequests);
    if (error && typeof error === 'object') failedBy.set(error, operation);
    const log = scope?.log ?? fallbackLog;
    if (log) {
      write(log, 'error', `r2.${event}_failed`, {
        ...fields,
        ...outcome(),
        ...describeR2Error(error),
      });
    }
    throw error;
  }
}

/**
 * Wraps one HTTP request of the SDK, inside its retry loop: it counts the request
 * and makes every retry visible together with the error that caused it.
 */
export async function countHttpRequest<T>(send: () => Promise<T>): Promise<T> {
  const call = calls.getStore();
  if (!call) return send();

  call.httpRequests += 1;
  if (call.httpRequests > 1) {
    diagnosticEvent(
      'r2.request_retried',
      {
        operation: call.operation,
        attempt: call.httpRequests,
        retryAttempt: call.httpRequests - 1,
        ...describeR2Error(call.lastError),
      },
      'warn',
    );
  }
  try {
    return await send();
  } catch (error) {
    call.lastError = error;
    throw error;
  }
}

/** R2 has one region name; the client is built with it and the logs report it. */
export const R2_REGION = 'auto';

/** What the R2 client is pointed at. Presence of credentials only, never a value. */
export function describeR2Client(config: R2Config) {
  const url = URL.canParse(config.endpoint) ? new URL(config.endpoint) : null;
  return {
    credentialsPresent: Boolean(config.accessKeyId && config.secretAccessKey),
    endpointHost: url?.hostname ?? 'invalid endpoint URL',
    // The dashboard shows the endpoint with the bucket appended; pasted like that
    // into R2_ENDPOINT, every request goes to <bucket>/<bucket>/<key>.
    endpointHasPath: url !== null && url.pathname !== '/',
    region: R2_REGION,
    bucket: config.bucket,
  };
}

/** Reported once per process: the client is built once and then reused. */
export function reportR2Client(config: R2Config): void {
  const scope = scopes.getStore();
  const log = scope?.log ?? fallbackLog;
  if (log) write(log, 'info', 'r2.client_initialized', { ...scope?.fields, ...describeR2Client(config) });
}

/** Cleanup never replaces the error that made it necessary, so it does not throw. */
export async function r2Cleanup(work: () => Promise<void>): Promise<void> {
  const startedAt = performance.now();
  let succeeded = true;
  diagnosticEvent('r2.cleanup_started', { phase: 'cleanup' });
  try {
    await work();
  } catch {
    // The store has already logged the operation that failed, with its error.
    succeeded = false;
  }
  diagnosticEvent(
    'r2.cleanup_completed',
    { phase: 'cleanup', succeeded, elapsedMs: since(startedAt) },
    succeeded ? 'info' : 'warn',
  );
}

// ── One upload across its requests ──────────────────────────────────────────

interface UploadRecord {
  uploadId: string;
  workspaceId?: string;
  startedAt: number;
  details: Record<string, unknown>;
  tally: OperationTally;
  coversWholeUpload: boolean;
  /** A summary already covers everything that has happened so far. */
  summarised: boolean;
  idle?: NodeJS.Timeout;
}

/** Just past the life of a part link: after this the browser cannot continue. */
const IDLE_MS = 16 * 60 * 1000;
const uploads = new Map<string, UploadRecord>();

function forget(record: UploadRecord): void {
  clearTimeout(record.idle);
  if (uploads.get(record.uploadId) === record) uploads.delete(record.uploadId);
}

function summarise(
  log: DiagnosticLogger,
  record: UploadRecord,
  finalOutcome: 'completed' | 'failed' | 'abandoned',
  fields: object = {},
): void {
  record.summarised = true;
  write(log, finalOutcome === 'completed' ? 'info' : 'warn', 'upload.diagnostic_summary', {
    uploadId: record.uploadId,
    workspaceId: record.workspaceId,
    ...record.details,
    ...fields,
    finalOutcome,
    totalDurationMs: since(record.startedAt),
    ...record.tally.summary(),
    coversWholeUpload: record.coversWholeUpload,
  });
}

/**
 * Adds the file's details to this upload's lines. Called once they are trusted:
 * after the body is validated, or after the stored row was found.
 */
export function describeUpload(details: {
  workspaceId: string;
  bucket?: string;
  objectKey?: string;
  sizeBytes: number;
  mimeType: string;
  fileExtension: string | null;
}): void {
  const scope = scopes.getStore();
  if (!scope) return;
  Object.assign(scope.fields, details);
  const record = recordOf.get(scope.fields);
  if (!record) return;
  const { workspaceId, ...file } = details;
  record.workspaceId = workspaceId;
  Object.assign(record.details, file);
  if (!uploads.has(record.uploadId)) uploads.set(record.uploadId, record);
}

const recordOf = new WeakMap<object, UploadRecord>();

/** The extension only: the name itself can say who someone is. */
export function safeExtension(fileName: string): string | null {
  return /\.([a-z0-9]{1,10})$/i.exec(fileName)?.[1]?.toLowerCase() ?? null;
}

/**
 * Runs one request of an upload and reports it. The upload ends, with a summary,
 * when it completes or when any of its requests fails; one that simply stops
 * (a closed tab, a blocked PUT) is summarised as abandoned.
 */
export async function runUploadStep<T>(
  input: {
    step: UploadStep;
    uploadId: string;
    workspaceId?: string;
    requestId: string;
    log: DiagnosticLogger;
    successStatus: number;
    partNumber?: number;
    /** False for an unproven caller: it must not touch a real upload's record. */
    trusted?: boolean;
  },
  work: () => Promise<T>,
): Promise<T> {
  const { step, uploadId, workspaceId, requestId, log } = input;
  const known = input.trusted === false ? undefined : uploads.get(uploadId);
  const record: UploadRecord =
    known && (!workspaceId || known.workspaceId === workspaceId)
      ? known
      : {
          uploadId,
          workspaceId,
          startedAt: performance.now(),
          details: {},
          tally: new OperationTally(),
          coversWholeUpload: step === 'session',
          summarised: false,
        };
  clearTimeout(record.idle);
  record.summarised = false;

  const startedAt = performance.now();
  const fields: Record<string, unknown> = {
    uploadId,
    requestId,
    workspaceId: record.workspaceId,
    step,
    ...(input.partNumber !== undefined ? { partNumber: input.partNumber } : {}),
    ...record.details,
  };
  recordOf.set(fields, record);
  const scope: Scope = {
    log,
    fields,
    tally: record.tally,
    phase: step === 'session' ? 'validation' : 'upload',
  };

  return scopes.run(scope, async () => {
    diagnosticEvent(step === 'session' ? 'upload.received' : 'upload.step_started');
    try {
      const result = await work();
      const outcome = { elapsedMs: since(startedAt), responseStatus: input.successStatus };
      if (step === 'complete') {
        diagnosticEvent('upload.completed', outcome);
        summarise(log, record, 'completed', { requestId });
      } else {
        diagnosticEvent('upload.step_completed', outcome);
      }
      return result;
    } catch (error) {
      // A route answers with an ApiError; what actually went wrong is its cause.
      const original = error instanceof ApiError && error.cause ? error.cause : error;
      const operation =
        original && typeof original === 'object' ? failedBy.get(original) : undefined;
      const response = toApiError(error);
      const failure = {
        failedPhase: operation ? OPERATIONS[operation].phase : scope.phase,
        failedOperation: operation ?? null,
      };
      diagnosticEvent(
        'upload.failed',
        {
          ...failure,
          elapsedMs: since(startedAt),
          responseStatus: response.statusCode,
          responseCode: response.code,
          ...(operation
            ? describeR2Error(original)
            : { ...describeError(original), errorCategory: 'application' }),
        },
        operation || response.statusCode >= 500 ? 'error' : 'warn',
      );
      summarise(log, record, 'failed', { requestId, ...failure });
      throw error;
    } finally {
      const finished = record.summarised && (step === 'session' || step === 'complete');
      if (finished || uploads.get(uploadId) !== record) {
        forget(record);
      } else {
        record.idle = setTimeout(() => {
          if (!record.summarised) summarise(log, record, 'abandoned');
          forget(record);
        }, IDLE_MS).unref();
      }
    }
  });
}
