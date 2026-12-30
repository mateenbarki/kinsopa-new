import type { FastifyPluginAsync } from 'fastify';
import { demoSignInEnabled } from '../env.js';
import { createDemoToken } from '../auth/demo.js';
import { ensureDemoAccount } from '../services/demo.js';
import { notFound } from '../lib/errors.js';

/**
 * "Demo sign in (dev only)". The switch lives here, on the server: production
 * answers `enabled: false` and the session endpoint is a 404, so the button is
 * inert rather than merely hidden.
 */
export const demoRoutes: FastifyPluginAsync = async (app) => {
  app.get('/v1/demo', async () => ({ enabled: demoSignInEnabled }));

  app.post('/v1/demo/session', async () => {
    if (!demoSignInEnabled) throw notFound('Not found.');
    await ensureDemoAccount();
    return { token: createDemoToken() };
  });
};
