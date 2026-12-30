import type { FastifyPluginAsync } from 'fastify';
import { pingDatabase } from '../db/client.js';
import { authConfigured, webhookConfigured } from '../env.js';

export const healthRoutes: FastifyPluginAsync = async (app) => {
  app.get('/healthz', async (_request, reply) => {
    const database = await pingDatabase();
    const body = {
      status: database ? 'ok' : 'degraded',
      database: database ? 'up' : 'down',
      // Configuration state only — never a value.
      auth: authConfigured ? 'configured' : 'not_configured',
      webhooks: webhookConfigured ? 'configured' : 'not_configured',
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
