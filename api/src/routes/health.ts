import type { FastifyPluginAsync } from 'fastify';
import { pingDatabase } from '../db/client.js';
import { authConfigured, env, webhookConfigured } from '../env.js';
import { mediaStorageSnapshot } from '../media/storage.js';
import { mediaToolsSnapshot } from '../media/tools.js';

export const healthRoutes: FastifyPluginAsync = async (app) => {
  app.get('/healthz', async (_request, reply) => {
    const database = await pingDatabase();
    const body = {
      status: database ? 'ok' : 'degraded',
      database: database ? 'up' : 'down',
      // Configuration state only — never a value.
      auth: authConfigured ? 'configured' : 'not_configured',
      webhooks: webhookConfigured ? 'configured' : 'not_configured',
      // Which store holds media, and the operations this process has made on it
      // since it started. Never a credential and never a link.
      media: mediaStorageSnapshot(),
      // Whether ffmpeg and ffprobe were found at startup, where, and which
      // version — so a deployed container can be checked without an upload.
      mediaTools: mediaToolsSnapshot(),
      // Which build of the image answers this request. `unknown` unless the image
      // was built with `--build-arg BUILD_REVISION=…`.
      build: { revision: env.BUILD_REVISION },
      uptimeSec: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
    };
    return reply.code(database ? 200 : 503).send(body);
  });

  app.get('/', async () => ({
    name: 'Kinsopa API',
    tagline: 'Post to every platform at once.',
    docs: '/healthz',
  }));
};
