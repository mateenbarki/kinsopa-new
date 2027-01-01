/**
 * ffmpeg and ffprobe are OS packages in the API image, not npm dependencies.
 * The startup check reports whether both are executable on PATH; /healthz
 * exposes the same result so a deploy can be checked without an upload.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';

const { checkMediaTools, mediaToolCommand, refreshMediaTools, resetMediaToolCache } = await import(
  '../src/media/tools.js'
);
const { buildApp } = await import('../src/app.js');
const { closeDatabase, db } = await import('../src/db/client.js');
const { users, workspaces } = await import('../src/db/schema.js');
const { upsertUserFromClerk } = await import('../src/services/users.js');

const clerkId = `tools_${randomUUID()}`;
let app: FastifyInstance;
let workspaceId = '';

beforeAll(async () => {
  app = await buildApp({ logger: false });
  await upsertUserFromClerk({ clerkId, email: `${clerkId}@example.test`, name: null, imageUrl: null });
});

afterAll(async () => {
  if (workspaceId) await db.delete(workspaces).where(inArray(workspaces.id, [workspaceId]));
  await db.delete(users).where(eq(users.clerkId, clerkId));
  await app.close();
  await closeDatabase();
});

describe('media tools', () => {
  it('finds and runs ffmpeg and ffprobe on PATH', async () => {
    const tools = await checkMediaTools();
    expect(tools.ffmpeg.available).toBe(true);
    expect(tools.ffprobe.available).toBe(true);
    expect(tools.ffmpeg.version).toMatch(/^\d+\./);
    expect(tools.ffprobe.version).toMatch(/^\d+\./);
  });

  it('resolves each binary to an absolute path', async () => {
    const tools = await checkMediaTools();
    // The reported path is what an operator checks in a container: a bare name
    // would hide which file actually ran.
    expect(tools.ffmpeg.path).toMatch(/^\//);
    expect(tools.ffprobe.path).toMatch(/^\//);
    expect(await mediaToolCommand('ffprobe')).toBe(tools.ffprobe.path);
  });

  it('still finds the binaries when PATH does not contain their directory', async () => {
    const original = process.env.PATH;
    try {
      // A container whose PATH was overridden: `command -v` finds nothing, the
      // files are still installed. This must not read as a missing package.
      process.env.PATH = '';
      resetMediaToolCache();
      const tools = await refreshMediaTools();
      expect(tools.ffmpeg.available).toBe(true);
      expect(tools.ffprobe.available).toBe(true);
      expect(tools.ffprobe.path).toMatch(/^\/(usr\/)?(local\/)?bin\/ffprobe$/);
    } finally {
      process.env.PATH = original;
      resetMediaToolCache();
      await refreshMediaTools();
    }
  });

  it('reports the startup check on /healthz', async () => {
    const response = await app.inject({ method: 'GET', url: '/healthz' });
    const body = response.json();
    expect(body.mediaTools).toMatchObject({
      ffmpeg: { available: true },
      ffprobe: { available: true },
    });
    // Which build answers: `unknown` unless the image was stamped at build time.
    expect(typeof body.build.revision).toBe('string');
  });
});
