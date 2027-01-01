/**
 * A controlled round trip through the configured bucket: write a tiny object,
 * read it back, compare, delete it. It uses the same client and store as real
 * uploads, so a wrong setting fails here exactly as it does there.
 *
 * The key is under `tmp/`, so if even the cleanup fails the bucket's lifecycle
 * rule removes the object.
 */

import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { r2Config } from '../env.js';
import {
  describeR2Client,
  diagnosticEvent,
  OperationTally,
  runInScope,
  type DiagnosticLogger,
} from '../media/diagnostics.js';
import { describeR2Error } from '../media/r2-errors.js';
import { mediaStore } from '../media/storage.js';

type StageName = 'client_init' | 'put_object' | 'get_object' | 'verify_contents' | 'delete_object';

interface StageResult {
  stage: StageName;
  ok: boolean;
  elapsedMs: number;
  error?: Record<string, unknown>;
}

export interface R2DiagnosticReport {
  ok: boolean;
  diagnosticId: string;
  objectKey: string;
  client: ReturnType<typeof describeR2Client> | null;
  failedStage: StageName | null;
  stages: StageResult[];
  operations: ReturnType<OperationTally['summary']>;
}

export async function runR2Diagnostic(input: {
  requestId: string;
  log: DiagnosticLogger;
}): Promise<R2DiagnosticReport> {
  const diagnosticId = randomUUID();
  const objectKey = `tmp/diagnostics/${diagnosticId}.txt`;
  const contents = Buffer.from(`kinsopa r2 diagnostic ${diagnosticId}`);
  const tally = new OperationTally();
  const stages: StageResult[] = [];

  /** Runs one stage and records it. False means the stages after it cannot run. */
  const stage = async (name: StageName, work: () => Promise<void>): Promise<boolean> => {
    const startedAt = performance.now();
    const elapsedMs = () => Math.round(performance.now() - startedAt);
    try {
      await work();
      stages.push({ stage: name, ok: true, elapsedMs: elapsedMs() });
      return true;
    } catch (error) {
      // The stack stays in the server log.
      const { errorStack, ...detail } = describeR2Error(error);
      stages.push({ stage: name, ok: false, elapsedMs: elapsedMs(), error: detail });
      diagnosticEvent('r2.diagnostic_stage_failed', { stage: name, ...detail, errorStack }, 'error');
      return false;
    }
  };

  const roundTrip = async (): Promise<void> => {
    if (!(await stage('client_init', async () => void mediaStore()))) return;
    const store = mediaStore();
    const dir = await mkdtemp(path.join(tmpdir(), 'kinsopa-r2-diagnostic-'));
    try {
      const filePath = path.join(dir, 'object.txt');
      await writeFile(filePath, contents);
      let received = Buffer.alloc(0);

      const written = await stage('put_object', () =>
        store.putFile({ key: objectKey, filePath, mime: 'text/plain', sizeBytes: contents.length }),
      );
      const read =
        written &&
        (await stage('get_object', async () => {
          const stream = await store.getStream(objectKey);
          if (!stream) throw new Error('The object that was just written does not exist.');
          const chunks: Buffer[] = [];
          for await (const chunk of stream) chunks.push(Buffer.from(chunk));
          received = Buffer.concat(chunks);
        }));
      if (read) {
        await stage('verify_contents', async () => {
          if (!received.equals(contents)) {
            throw new Error(
              `Read ${received.length} bytes back that are not the ${contents.length} bytes written.`,
            );
          }
        });
      }
    } finally {
      // Also after a failed write: a lost response can leave the object behind.
      await stage('delete_object', () => store.deleteObject(objectKey));
      await rm(dir, { recursive: true, force: true });
    }
  };

  return runInScope(
    { log: input.log, tally, fields: { diagnosticId, requestId: input.requestId } },
    async () => {
      diagnosticEvent('r2.diagnostic_started', { objectKey });
      await roundTrip();
      const failedStage = stages.find((entry) => !entry.ok)?.stage ?? null;
      const operations = tally.summary();
      diagnosticEvent(
        'r2.diagnostic_completed',
        { objectKey, ok: failedStage === null, failedStage, ...operations },
        failedStage === null ? 'info' : 'error',
      );
      return {
        ok: failedStage === null,
        diagnosticId,
        objectKey,
        client: r2Config ? describeR2Client(r2Config) : null,
        failedStage,
        stages,
        operations,
      };
    },
  );
}
