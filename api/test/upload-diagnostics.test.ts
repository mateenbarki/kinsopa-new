/**
 * The upload pipeline's diagnostic log, through the real routes, the real AWS SDK
 * and the real logger. Only R2 is replaced, by a small S3 server on localhost
 * that can be told to fail the way R2 does.
 */
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';

interface S3Request {
  method: string;
  url: string;
}
interface Failure {
  status: number;
  code: string;
  /** How many requests fail before the server recovers. */
  times?: number;
  only?: (request: S3Request) => boolean;
}

const s3 = await vi.hoisted(async () => {
  const { createServer } = await import('node:http');
  const state = {
    objects: new Map<string, Buffer>(),
    parts: new Map<string, Buffer>(),
    requests: [] as { method: string; url: string }[],
    failure: null as null | Failure,
    corruptReads: false,
  };
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const url = new URL(req.url!, 'http://s3');
      const request = { method: req.method!, url: req.url! };
      state.requests.push(request);
      res.setHeader('x-amz-request-id', `req-${state.requests.length}`);
      res.setHeader('cf-ray', 'ray-1');

      const failure = state.failure;
      if (failure && (!failure.only || failure.only(request)) && (failure.times ?? 1) > 0) {
        if (failure.times !== undefined) failure.times -= 1;
        res.writeHead(failure.status, { 'content-type': 'application/xml' });
        // AWS echoes these for a bad signature; neither may reach the log.
        res.end(
          `<?xml version="1.0"?><Error><Code>${failure.code}</Code><Message>Refused</Message>` +
            `<AWSAccessKeyId>test-access-key-id</AWSAccessKeyId>` +
            `<StringToSign>AWS4-HMAC-SHA256 sensitive</StringToSign></Error>`,
        );
        return;
      }

      const body = Buffer.concat(chunks);
      const xml = (content: string) => {
        res.writeHead(200, { 'content-type': 'application/xml' });
        res.end(`<?xml version="1.0"?>${content}`);
      };
      const key = url.pathname;
      if (req.method === 'POST' && url.searchParams.has('uploads')) {
        xml('<InitiateMultipartUploadResult><UploadId>mp-1</UploadId></InitiateMultipartUploadResult>');
      } else if (req.method === 'PUT' && url.searchParams.has('partNumber')) {
        state.parts.set(key, body);
        res.setHeader('etag', '"part-etag"');
        res.end();
      } else if (req.method === 'POST') {
        state.objects.set(key, state.parts.get(key)!);
        xml('<CompleteMultipartUploadResult><ETag>"done"</ETag></CompleteMultipartUploadResult>');
      } else if (req.method === 'PUT') {
        state.objects.set(key, body);
        res.end();
      } else if (req.method === 'GET') {
        const object = state.objects.get(key);
        res.statusCode = object ? 200 : 404;
        res.end(state.corruptReads ? 'something else' : object);
      } else {
        state.objects.delete(key);
        res.statusCode = 204;
        res.end();
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  Object.assign(process.env, {
    R2_ACCOUNT_ID: 'test-account',
    R2_ACCESS_KEY_ID: 'test-access-key-id',
    R2_SECRET_ACCESS_KEY: 'test-secret-access-key',
    R2_BUCKET_NAME: 'kinsopa-media-temp',
    R2_ENDPOINT: `http://127.0.0.1:${port}`,
    MEDIA_URL_SECRET: 'test-media-url-secret-test-media-url-secret',
    MEDIA_TMP_DIR: '/tmp',
    ADMIN_USER_IDS: 'user_operator',
    LOG_LEVEL: 'info',
  });
  return { state, server };
});

const { buildApp } = await import('../src/app.js');
const { closeDatabase, db } = await import('../src/db/client.js');
const { seedPlans } = await import('../src/db/seed.js');
const { users, workspaces } = await import('../src/db/schema.js');
const { upsertUserFromClerk } = await import('../src/services/users.js');
const { setComplimentaryAccess } = await import('../src/services/subscriptions.js');
const { setMediaStore } = await import('../src/media/storage.js');
const { classifyR2Error, redact } = await import('../src/media/r2-errors.js');

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
const SECRETS = ['test-access-key-id', 'test-secret-access-key', 'X-Amz-Signature', 'StringToSign', 'AWS4-HMAC'];

type Line = Record<string, unknown> & { event?: string };
const clerkId = `diag_${randomUUID()}`;
let app: FastifyInstance;
let workspaceId = '';
let output: string[] = [];

const lines = (): Line[] =>
  output.map((line) => JSON.parse(line) as Line).filter((line) => line.event !== undefined);
const events = () => lines().map((line) => line.event);
const find = (event: string) => lines().find((line) => line.event === event)!;

const as = (user: string | null, method: 'POST' | 'PUT', url: string, payload?: object | Buffer) =>
  app.inject({
    method,
    url,
    headers: {
      ...(user ? { 'x-test-user': user } : {}),
      ...(Buffer.isBuffer(payload) ? { 'content-type': 'application/octet-stream' } : {}),
    },
    ...(payload ? { payload } : {}),
  });

const start = (mimeType = 'image/png') =>
  as(clerkId, 'POST', `/v1/workspaces/${workspaceId}/media`, {
    fileName: 'jane-doe-passport.PNG',
    mimeType,
    sizeBytes: PNG.length,
    kind: 'image',
  });

/** The browser's three requests, in order. */
async function upload(body = PNG) {
  const session = (await start()).json();
  const url = new URL(session.parts[0].url);
  const part = await as(null, 'PUT', url.pathname.replace(/^\/api/, '') + url.search, body);
  const complete = await as(
    clerkId,
    'POST',
    `/v1/workspaces/${workspaceId}/media/${session.assetId}/complete`,
  );
  return { session, part, complete };
}

beforeAll(async () => {
  await seedPlans();
  app = await buildApp({
    logStream: { write: (line) => void output.push(line) },
    resolveUserId: async (request) => (request.headers['x-test-user'] as string | undefined) ?? null,
  });
  await upsertUserFromClerk({ clerkId, email: `${clerkId}@example.test`, name: null, imageUrl: null });
  await setComplimentaryAccess(`${clerkId}@example.test`, true);
  workspaceId = (await as(clerkId, 'POST', '/v1/workspaces', { name: 'Diagnostics' })).json()
    .workspace.id;
});

beforeEach(() => {
  output = [];
  s3.state.requests = [];
  s3.state.objects.clear();
  s3.state.failure = null;
  s3.state.corruptReads = false;
  setMediaStore(null);
});

afterAll(async () => {
  await db.delete(workspaces).where(inArray(workspaces.id, [workspaceId]));
  await db.delete(users).where(eq(users.clerkId, clerkId));
  await app.close();
  s3.server.close();
  await closeDatabase();
});

describe('a successful upload', () => {
  it('logs every stage under one id and totals the requests', async () => {
    const { session, complete } = await upload();
    expect(complete.statusCode).toBe(200);

    expect(events()).toEqual([
      'upload.received',
      'upload.validation_started',
      'upload.validation_completed',
      'r2.client_initialized',
      'r2.create_multipart_upload_started',
      'r2.create_multipart_upload_succeeded',
      'upload.step_completed',
      'upload.step_started',
      'r2.upload_part_started',
      'r2.upload_part_succeeded',
      'upload.step_completed',
      'upload.step_started',
      'r2.complete_multipart_upload_started',
      'r2.complete_multipart_upload_succeeded',
      'r2.get_object_started',
      'r2.get_object_succeeded',
      'upload.completed',
      'upload.diagnostic_summary',
    ]);
    expect(new Set(lines().map((line) => line.uploadId))).toEqual(new Set([session.assetId]));

    expect(find('r2.client_initialized')).toMatchObject({
      credentialsPresent: true,
      endpointHost: '127.0.0.1',
      region: 'auto',
      bucket: 'kinsopa-media-temp',
    });
    expect(find('r2.upload_part_succeeded')).toMatchObject({
      operation: 'UploadPart',
      workspaceId,
      objectKey: `media/workspaces/${workspaceId}/assets/${session.assetId}/original`,
      sizeBytes: PNG.length,
      mimeType: 'image/png',
      fileExtension: 'png',
      httpStatusCode: 200,
      retries: 0,
    });
    expect(find('upload.diagnostic_summary')).toMatchObject({
      finalOutcome: 'completed',
      r2OperationsAttempted: 4,
      r2OperationsSucceeded: 4,
      r2OperationsFailed: 0,
      classARequests: 3,
      classBRequests: 1,
      retryCount: 0,
      coversWholeUpload: true,
    });
    // The diagnostics add no request of their own.
    expect(s3.state.requests).toHaveLength(4);
  });
});

describe('a failed upload', () => {
  it('reports AccessDenied with the operation, the metadata and the stack, without retrying', async () => {
    s3.state.failure = { status: 403, code: 'AccessDenied' };
    const response = await start();

    // The public answer is what it was before.
    expect(response.statusCode).toBe(500);
    expect(response.json()).toEqual({
      error: { code: 'internal_error', message: 'Something went wrong.' },
    });
    expect(s3.state.requests).toHaveLength(1);

    expect(find('r2.create_multipart_upload_failed')).toMatchObject({
      operation: 'CreateMultipartUpload',
      phase: 'upload',
      errorName: 'AccessDenied',
      errorCode: 'AccessDenied',
      errorMessage: 'Refused',
      errorCategory: 'authorization',
      permanent: true,
      httpStatusCode: 403,
      awsRequestId: 'req-1',
      cfRay: 'ray-1',
      retries: 0,
      errorMetadata: { httpStatusCode: 403, attempts: 1 },
    });
    expect(find('r2.create_multipart_upload_failed').errorStack).toContain('AccessDenied');
    expect(find('upload.failed')).toMatchObject({
      failedOperation: 'CreateMultipartUpload',
      failedPhase: 'upload',
      errorCode: 'AccessDenied',
      responseStatus: 500,
    });
    expect(find('upload.diagnostic_summary')).toMatchObject({
      finalOutcome: 'failed',
      r2OperationsFailed: 1,
      classARequests: 1,
      retryCount: 0,
    });
  });

  it.each([
    ['SignatureDoesNotMatch', 403, 'signature'],
    ['Unauthorized', 401, 'authentication'],
    ['NoSuchBucket', 404, 'bucket'],
  ])('classifies %s and does not retry it', async (code, status, category) => {
    s3.state.failure = { status, code };
    await start();
    expect(s3.state.requests).toHaveLength(1);
    expect(find('r2.create_multipart_upload_failed')).toMatchObject({
      errorCode: code,
      errorCategory: category,
      permanent: true,
    });
  });

  it('keeps the R2 error of a refused read, and blames it rather than the cleanup', async () => {
    s3.state.failure = {
      status: 403,
      code: 'AccessDenied',
      only: (request) => request.method === 'GET' || request.method === 'DELETE',
    };
    const { complete } = await upload();

    expect(complete.statusCode).toBe(422);
    expect(complete.json().error.code).toBe('media_processing_failed');
    expect(events().slice(-7)).toEqual([
      'r2.get_object_failed',
      'r2.cleanup_started',
      'r2.delete_object_started',
      'r2.delete_object_failed',
      'r2.cleanup_completed',
      'upload.failed',
      'upload.diagnostic_summary',
    ]);
    expect(find('upload.failed')).toMatchObject({
      failedOperation: 'GetObject',
      failedPhase: 'retrieval',
      errorCode: 'AccessDenied',
    });
    expect(find('r2.cleanup_completed').succeeded).toBe(false);
  });

  it('says when the file, not R2, was the problem', async () => {
    const { complete } = await upload(Buffer.alloc(PNG.length, 1));
    expect(complete.statusCode).toBe(400);
    expect(find('upload.failed')).toMatchObject({
      failedOperation: null,
      failedPhase: 'verification',
      errorCategory: 'application',
    });
    expect(events()).toContain('r2.delete_object_succeeded');
  });

  it('makes a retry of a temporary failure visible and counts it', async () => {
    s3.state.failure = { status: 503, code: 'ServiceUnavailable', times: 1 };
    const response = await start();
    expect(response.statusCode).toBe(201);
    expect(s3.state.requests).toHaveLength(2);
    expect(find('r2.request_retried')).toMatchObject({
      operation: 'CreateMultipartUpload',
      attempt: 2,
      retryAttempt: 1,
      errorCode: 'ServiceUnavailable',
      errorCategory: 'server',
    });
    expect(find('r2.create_multipart_upload_succeeded')).toMatchObject({
      httpRequests: 2,
      retries: 1,
    });
  });

  it('stops at validation without an R2 request', async () => {
    const response = await start('text/plain');
    expect(response.statusCode).toBe(400);
    expect(events()).toEqual([
      'upload.received',
      'upload.validation_started',
      'upload.failed',
      'upload.diagnostic_summary',
    ]);
    expect(find('upload.failed').failedPhase).toBe('validation');
  });

  it('summarises an upload whose parts never arrive', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      // Only the session is made under fake timers; the SDK does not wait on one here.
      await start();
      await vi.advanceTimersByTimeAsync(17 * 60 * 1000);
    } finally {
      vi.useRealTimers();
    }
    expect(find('upload.diagnostic_summary')).toMatchObject({
      finalOutcome: 'abandoned',
      classARequests: 1,
    });
  });
});

describe('what never reaches the log', () => {
  it('holds no credential, signature or file name', async () => {
    await upload();
    for (const code of ['AccessDenied', 'SignatureDoesNotMatch']) {
      s3.state.failure = { status: 403, code };
      await start();
    }
    const diagnostic = output.filter((line) => 'event' in JSON.parse(line)).join('\n');
    for (const secret of [...SECRETS, 'jane-doe', 'mp-1']) expect(diagnostic).not.toContain(secret);
    expect(output.join('\n')).not.toContain('test-secret-access-key');
    // The framework's own request line must not keep a working upload link either.
    expect(output.join('\n')).toContain('/v1/media/part?');
    expect(output.join('\n')).not.toMatch(/sig=(?!\[redacted\])/);
  });

  it('removes credentials and signed query values from free text', () => {
    expect(
      redact('GET https://h/b/k?X-Amz-Credential=abc&X-Amz-Signature=def key test-secret-access-key'),
    ).toBe('GET https://h/b/k?X-Amz-Credential=[redacted]&X-Amz-Signature=[redacted] key [redacted]');
  });

  it('recognises a connection failure', () => {
    const error = Object.assign(new Error('getaddrinfo ENOTFOUND host'), { code: 'ENOTFOUND' });
    expect(classifyR2Error(error)).toBe('network');
  });
});

describe('the administrator R2 check', () => {
  const url = '/v1/admin/diagnostics/r2';

  it('is closed to everyone who is not a listed operator', async () => {
    expect((await as(null, 'POST', url)).statusCode).toBe(401);
    // Owning a workspace does not make someone an operator of the server.
    expect((await as(clerkId, 'POST', url)).statusCode).toBe(404);
    expect(s3.state.requests).toHaveLength(0);
  });

  it('writes, reads, compares and deletes one object', async () => {
    const response = await as('user_operator', 'POST', url);
    const report = response.json();
    expect(report).toMatchObject({ ok: true, failedStage: null });
    expect(report.stages.map((entry: { stage: string }) => entry.stage)).toEqual([
      'client_init',
      'put_object',
      'get_object',
      'verify_contents',
      'delete_object',
    ]);
    expect(s3.state.objects.size).toBe(0);
    expect(s3.state.requests).toHaveLength(3);
    for (const secret of SECRETS) expect(response.body).not.toContain(secret);
  });

  it('names the failed stage and still attempts the cleanup', async () => {
    s3.state.failure = { status: 403, code: 'AccessDenied', only: (r) => r.method === 'PUT' };
    const response = await as('user_operator', 'POST', url);
    expect(response.json()).toMatchObject({
      ok: false,
      failedStage: 'put_object',
      stages: [
        { stage: 'client_init', ok: true },
        { stage: 'put_object', ok: false, error: { errorCode: 'AccessDenied', httpStatusCode: 403 } },
        { stage: 'delete_object', ok: true },
      ],
    });
    expect(response.body).not.toContain('errorStack');
  });

  it('notices contents that changed', async () => {
    s3.state.corruptReads = true;
    const report = (await as('user_operator', 'POST', url)).json();
    expect(report.failedStage).toBe('verify_contents');
    expect(s3.state.objects.size).toBe(0);
  });
});
