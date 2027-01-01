/** Operator endpoints. Every route here starts with `requireAdministrator`. */

import type { FastifyPluginAsync } from 'fastify';
import { requireAdministrator } from '../lib/access.js';
import { runR2Diagnostic } from '../services/r2-diagnostic.js';

export const adminRoutes: FastifyPluginAsync = async (app) => {
  // A POST because it writes: one small object, which it then deletes. A failed
  // check is still a 200 with `ok: false`, since the check itself did run.
  app.post(
    '/v1/admin/diagnostics/r2',
    { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } },
    async (request, reply) => {
      requireAdministrator(request);
      reply.header('cache-control', 'no-store');
      return runR2Diagnostic({ requestId: request.id, log: request.log });
    },
  );
};
