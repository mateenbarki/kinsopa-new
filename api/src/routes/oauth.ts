import type { FastifyPluginAsync } from 'fastify';
import { requestIp } from '../lib/access.js';
import { completeConnection } from '../services/oauth.js';

/**
 * The provider redirects the browser here. There is no session on this request:
 * the single-use state row carries the workspace and the user.
 */
export const oauthRoutes: FastifyPluginAsync = async (app) => {
  app.get('/v1/oauth/:platform/callback', async (request, reply) => {
    const { platform } = request.params as { platform: string };
    const query = request.query as { code?: string; state?: string; error?: string };

    const result = await completeConnection({
      platform,
      code: query.code,
      state: query.state,
      error: query.error,
      ip: requestIp(request),
    });

    return reply.header('cache-control', 'no-store').redirect(result.redirectUrl);
  });
};
