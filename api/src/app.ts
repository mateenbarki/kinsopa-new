import Fastify, { type FastifyError, type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import { ZodError, z } from 'zod';
import { allowedOrigins, env, r2Config } from './env.js';
import { mediaStorageBackend } from './media/storage.js';
import { describeDatabaseError, isSchemaProblem } from './db/errors.js';
import { ApiError, notFound, sendError } from './lib/errors.js';
import { authPlugin, defaultUserIdResolver, type UserIdResolver } from './plugins/auth.js';
import { healthRoutes } from './routes/health.js';
import { meRoutes } from './routes/me.js';
import { workspaceRoutes } from './routes/workspaces.js';
import { postRoutes } from './routes/posts.js';
import { mediaRoutes } from './routes/media.js';
import { publishRoutes } from './routes/publish.js';
import { connectionRoutes } from './routes/connections.js';
import { oauthRoutes } from './routes/oauth.js';
import { publicRoutes } from './routes/public.js';
import { demoRoutes } from './routes/demo.js';
import { webhookRoutes } from './routes/webhooks.js';
import { billingRoutes } from './routes/billing.js';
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

  // Ids are uuid columns: anything else cannot exist, and must not reach the database.
  app.addHook('preValidation', async (request) => {
    const params = (request.params ?? {}) as Record<string, string>;
    for (const [name, value] of Object.entries(params)) {
      if (name.endsWith('Id') && !z.uuid().safeParse(value).success) {
        throw notFound('Not found.');
      }
    }
  });

  app.setNotFoundHandler((_request, reply) => {
    sendError(reply, notFound('That endpoint does not exist.'));
  });

  app.setErrorHandler((error: FastifyError, request, reply) => {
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

    // A failed query is logged with the SQLSTATE and the column, table or
    // constraint it names: without them the production log is only a query.
    const database = describeDatabaseError(error);
    request.log.error(
      { err: { message: error.message, name: error.name, ...database } },
      'unhandled error',
    );
    if (isSchemaProblem(database)) {
      return sendError(
        reply,
        new ApiError(
          503,
          'database_unavailable',
          'The server cannot read its database right now. Please try again in a moment.',
        ),
      );
    }
    return sendError(reply, new ApiError(500, 'internal_error', 'Something went wrong.'));
  });

  await app.register(healthRoutes);
  await app.register(publicRoutes);
  await app.register(demoRoutes);
  await app.register(webhookRoutes);
  await app.register(billingRoutes);
  await app.register(meRoutes);
  await app.register(workspaceRoutes);
  await app.register(postRoutes);
  await app.register(mediaRoutes);
  await app.register(publishRoutes);
  await app.register(connectionRoutes);
  await app.register(oauthRoutes);
  await app.register(invitationRoutes);

  // Media storage is the one integration whose absence stops uploads entirely, so
  // it is stated once, plainly, at startup.
  if (r2Config) {
    app.log.info({ backend: mediaStorageBackend() }, 'media storage ready');
  } else {
    app.log.warn(
      'R2 is not configured: media uploads and publishing are unavailable. Set ' +
        'R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY and R2_BUCKET_NAME to store ' +
        'media in Cloudflare R2.',
    );
  }

  return app;
}
