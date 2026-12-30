import fp from 'fastify-plugin';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { UserRow } from '../db/schema.js';
import { extractBearerToken, verifySessionToken } from '../auth/clerk.js';
import { verifyDemoToken } from '../auth/demo.js';
import { unauthorized } from '../lib/errors.js';
import { ensureUser } from '../services/users.js';

declare module 'fastify' {
  interface FastifyRequest {
    authUserId: string | null;
    actorUser: UserRow | null;
  }
  interface FastifyInstance {
    requireUser(request: FastifyRequest): Promise<UserRow>;
  }
}

export type UserIdResolver = (request: FastifyRequest) => Promise<string | null>;

export const defaultUserIdResolver: UserIdResolver = async (request) => {
  const token = extractBearerToken(request.headers.authorization);
  if (!token) return null;
  // The development demo token is only ever verifiable outside production.
  if (token.startsWith('demo.')) return verifyDemoToken(token);
  return verifySessionToken(token);
};

/**
 * Every request resolves an identity, but only routes that call `requireUser`
 * touch the database. `resolveUserId` is injectable so tests can drive the real
 * routes as different signed-in users without weakening production auth.
 */
export const authPlugin = fp<{ resolveUserId: UserIdResolver }>(
  async (app: FastifyInstance, options) => {
    app.decorateRequest('authUserId', null);
    app.decorateRequest('actorUser', null);

    app.addHook('preHandler', async (request) => {
      request.authUserId = await options.resolveUserId(request);
    });

    app.decorate('requireUser', async (request: FastifyRequest): Promise<UserRow> => {
      if (!request.authUserId) {
        throw unauthorized();
      }
      if (request.actorUser) return request.actorUser;
      const user = await ensureUser(request.authUserId);
      request.actorUser = user;
      return user;
    });
  },
);
