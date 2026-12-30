import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import { ZodError } from 'zod';
import { allowedOrigins, env } from './env.js';
import { ApiError, notFound, sendError } from './lib/errors.js';
import { authPlugin, defaultUserIdResolver, type UserIdResolver } from './plugins/auth.js';
import { healthRoutes } from './routes/health.js';
import { meRoutes } from './routes/me.js';
import { workspaceRoutes } from './routes/workspaces.js';
import { postRoutes } from './routes/posts.js';
import { connectionRoutes } from './routes/connections.js';
import { publicRoutes } from './routes/public.js';
import { webhookRoutes } from './routes/webhooks.js';
import { invitationRoutes } from './routes/invitations.js';

export interface BuildAppOptions {
  resolveUserId?: UserIdResolver;
  logger?: boolean;
}

export async function buildApp(options: BuildAppOptions = {}): Promise<FastifyInstance> {
  const app = Fastify({
    trustProxy: true,
    bodyLimit: 1024 * 1024,
    logger:
      options.logger === false
        ? false
        : {
            level: env.LOG_LEVEL,
            // Anything that could carry a credential is redacted before it is written.
            redact: {
              paths: [
                'req.headers.authorization',
                'req.headers.cookie',
                'req.headers["x-api-key"]',
                'res.headers["set-cookie"]',
                '*.token',
                '*.accessToken',
                '*.refreshToken',
                '*.access_token',
                '*.refresh_token',
                '*.code',
                '*.codeVerifier',
                '*.secret',
                '*.clientSecret',
                '*.password',
              ],
              censor: '[redacted]',
            },
          },
  });

  await app.register(helmet, {
    contentSecurityPolicy: false,
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  });

  await app.register(cors, {
    origin(origin, callback) {
      // Same-origin and server-to-server requests carry no Origin header.
      if (!origin) return callback(null, true);
      if (allowedOrigins.includes(origin)) return callback(null, true);
      return callback(null, false);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['content-type', 'authorization'],
    maxAge: 600,
  });

  await app.register(rateLimit, {
    global: true,
    max: 300,
    timeWindow: '1 minute',
    keyGenerator: (request) => request.authUserId ?? request.ip,
  });

  await app.register(authPlugin, {
    resolveUserId: options.resolveUserId ?? defaultUserIdResolver,
  });

  await app.register(healthRoutes);
  await app.register(publicRoutes);
  await app.register(webhookRoutes);
  await app.register(meRoutes);
  await app.register(workspaceRoutes);
  await app.register(postRoutes);
  await app.register(connectionRoutes);
  await app.register(invitationRoutes);

  app.setNotFoundHandler((_request, reply) => {
    sendError(reply, notFound('That endpoint does not exist.'));
  });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof ApiError) {
      return sendError(reply, error);
    }
    if (error instanceof ZodError) {
      return sendError(
        reply,
        new ApiError(
          400,
          'bad_request',
          'Some fields need attention.',
          error.issues.map((issue) => ({
            field: issue.path.join('.') || '(root)',
            message: issue.message,
          })),
        ),
      );
    }
    if (typeof error.statusCode === 'number' && error.statusCode < 500) {
      return sendError(reply, new ApiError(error.statusCode, 'bad_request', error.message));
    }

    request.log.error({ err: { message: error.message, name: error.name } }, 'unhandled error');
    return sendError(reply, new ApiError(500, 'internal_error', 'Something went wrong.'));
  });

  return app;
}
