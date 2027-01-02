/**
 * The production entry point, started the way the image starts it.
 *
 * Posts once stayed on "Waiting" forever because `server.ts` only started the worker when
 * an undocumented variable was set. So this runs the real `server.ts` in a process of its
 * own, with the variables DEPLOY.md asks for and no others, and waits for a post to go out.
 *
 * The child works on a database made for this file, because its worker takes every due job
 * it finds. The provider is fake: `fetch` is replaced before the server loads.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const adminUrl = process.env.DATABASE_URL!;
const database = `kinsopa_startup_${randomBytes(6).toString('hex')}`;
const scratchUrl = new URL(adminUrl);
scratchUrl.pathname = `/${database}`;
process.env.DATABASE_URL = scratchUrl.toString();
process.env.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 5).toString('base64');

const { closeDatabase, db } = await import('../src/db/client.js');
const { runMigrations } = await import('../src/db/migrations.js');
const schema = await import('../src/db/schema.js');
const { seal } = await import('../src/lib/crypto.js');
const { enqueuePublish, saveTargets } = await import('../src/publish/engine.js');

const apiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOKEN = 'token-that-must-never-be-logged';
const children: { process: ChildProcess; output: () => string }[] = [];
let workspaceId = '';
let userId = '';
let accountId = '';

async function admin(statement: string): Promise<void> {
  const client = new Client({ connectionString: adminUrl });
  await client.connect();
  try {
    await client.query(statement);
  } finally {
    await client.end();
  }
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      probe.close(() => resolve(typeof address === 'object' && address ? address.port : 0));
    });
  });
}

const FAKE_PROVIDER = `data:text/javascript,${encodeURIComponent(`
  let posts = 0;
  globalThis.fetch = async (url) => {
    if (String(url).includes('fields=access_token')) return Response.json({ access_token: 'page-token' });
    console.log('fake-provider ' + new URL(String(url)).pathname);
    posts += 1;
    return new Response(JSON.stringify({ id: 'page_' + posts }), {
      status: 200, headers: { 'content-type': 'application/json' },
    });
  };
`)}`;

async function startServer(extra: Record<string, string> = {}) {
  const port = await freePort();
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', '--import', FAKE_PROVIDER, 'src/server.ts'],
    {
      cwd: apiRoot,
      env: {
        PATH: process.env.PATH,
        NODE_ENV: 'production',
        HOST: '127.0.0.1',
        PORT: String(port),
        DATABASE_URL: process.env.DATABASE_URL,
        WEB_ORIGIN: 'https://kinsopa.test',
        API_PUBLIC_URL: 'https://api.kinsopa.test',
        TOKEN_ENCRYPTION_KEY: process.env.TOKEN_ENCRYPTION_KEY,
        ...extra,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let output = '';
  child.stdout.on('data', (chunk) => (output += String(chunk)));
  child.stderr.on('data', (chunk) => (output += String(chunk)));
  const started = { process: child, output: () => output };
  children.push(started);
  await vi.waitFor(() => expect(output).toContain('Server listening'), { timeout: 30_000, interval: 50 });
  return { ...started, health: async () => (await fetch(`http://127.0.0.1:${port}/healthz`)).json() };
}

async function queuePost(): Promise<string> {
  const [post] = await db
    .insert(schema.posts)
    .values({ workspaceId, authorUserId: userId, body: 'Hello', hashtags: [] })
    .returning({ id: schema.posts.id });
  const target = { socialAccountId: accountId, body: 'Hello', hashtags: [], media: [], options: {} };
  await saveTargets({
    workspaceId, postId: post!.id, postType: 'text', body: 'Hello', hashtags: [], targets: [target],
    scheduledAt: null, timeZone: null,
  });
  await enqueuePublish({ workspaceId, postId: post!.id, scheduledAt: null });
  return post!.id;
}

async function jobOf(postId: string) {
  const [job] = await db.select().from(schema.publishJobs).where(eq(schema.publishJobs.postId, postId));
  return job!;
}

beforeAll(async () => {
  await admin(`create database ${database}`);
  await runMigrations();
  const [user] = await db
    .insert(schema.users)
    .values({ clerkId: `startup_${randomUUID()}`, email: 'startup@example.test' })
    .returning({ id: schema.users.id });
  userId = user!.id;
  const [workspace] = await db
    .insert(schema.workspaces)
    .values({ name: 'Startup', slug: `startup-${randomUUID()}`, ownerUserId: userId })
    .returning({ id: schema.workspaces.id });
  workspaceId = workspace!.id;
  const [account] = await db
    .insert(schema.socialAccounts)
    .values({ workspaceId, platform: 'facebook', externalId: 'page', displayName: 'Page', status: 'connected' })
    .returning({ id: schema.socialAccounts.id });
  accountId = account!.id;
  const bundle = { accessToken: TOKEN, expiresAt: null, extra: { pageId: 'page', loginType: 'facebook-unified' } };
  await db
    .insert(schema.socialCredentials)
    .values({ socialAccountId: accountId, ...seal(JSON.stringify(bundle)) });
}, 60_000);

afterEach(async () => {
  for (const { process: child } of children.splice(0)) {
    if (child.exitCode !== null) continue;
    const exited = new Promise((resolve) => child.once('exit', resolve));
    child.kill('SIGTERM');
    await exited;
  }
}, 30_000);

afterAll(async () => {
  await closeDatabase();
  await admin(`drop database if exists ${database} with (force)`);
});

describe('the API as it is deployed', () => {
  it('publishes a waiting post without any worker variable', { timeout: 60_000 }, async () => {
    const postId = await queuePost();
    const server = await startServer();

    await vi.waitFor(async () => expect((await jobOf(postId)).status).toBe('succeeded'), {
      timeout: 15_000, interval: 100,
    });
    expect((await jobOf(postId)).attempts).toBe(1);
    expect(server.output().match(/fake-provider/g)).toHaveLength(1);

    const [post] = await db.select().from(schema.posts).where(eq(schema.posts.id, postId));
    expect(post!.status).toBe('published');
    // The first tick is over once the health check has one to report.
    await vi.waitFor(async () =>
      expect((await server.health()).worker).toMatchObject({
        enabled: true, started: true, activeJobs: 0, lastError: null,
        lastSuccessfulTick: expect.stringMatching(/Z$/),
      }),
    );

    for (const event of ['worker_started', 'worker_tick', 'job_claimed', 'job_started', 'adapter_started', 'adapter_response', 'job_completed']) {
      expect(server.output()).toContain(`publish.${event}`);
    }
    expect(server.output()).not.toContain(TOKEN);

    // And it keeps going: this one is queued long after the start.
    const later = await queuePost();
    await vi.waitFor(async () => expect((await jobOf(later)).status).toBe('succeeded'), {
      timeout: 15_000, interval: 100,
    });
  });

  it('treats an empty variable as unset', { timeout: 60_000 }, async () => {
    const server = await startServer({ WORKER_ENABLED: '' });
    expect((await server.health()).worker).toMatchObject({ enabled: true, started: true });
  });

  it('says so loudly when the worker is switched off', { timeout: 60_000 }, async () => {
    const postId = await queuePost();
    const server = await startServer({ WORKER_ENABLED: '0' });
    await vi.waitFor(() => expect(server.output()).toContain('publish.worker_disabled'));
    expect((await server.health()).worker).toMatchObject({
      enabled: false, started: false, lastSuccessfulTick: null,
    });
    expect((await jobOf(postId)).status).toBe('queued');
  });
});
