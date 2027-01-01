import Fastify, { type FastifyError, type FastifyInstance, type FastifyRequest } from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import { z } from 'zod';
import { allowedOrigins, env, r2Config } from './env.js';
import { setDiagnosticLogger } from './media/diagnostics.js';
import { redact } from './media/r2-errors.js';
import { mediaStorageBackend } from './media/storage.js';
import { refreshMediaTools } from './media/tools.js';
import { describeDatabaseError } from './db/errors.js';
import { ApiError, notFound, sendError, toApiError } from './lib/errors.js';
import { authPlugin, defaultUserIdResolver, type UserIdResolver } from './plugins/auth.js';
import { adminRoutes } from './routes/admin.js';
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
  /** Receives the log lines instead of stdout. Only for tests. */
  logStream?: { write(line: string): void };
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
            ...(options.logStream ? { stream: options.logStream } : {}),
            serializers: {
              // What Fastify logs by default, with the signature of a media link removed:
              // the full URL of a part is a working upload link.
              req: (request: FastifyRequest) => ({
                method: request.method,
                url: redact(request.url),
                host: request.host,
                remoteAddress: request.ip,
                remotePort: request.socket?.remotePort,
              }),
            },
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

  setDiagnosticLogger(app.log);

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
    // PUT is the browser's upload part request: `PUT /v1/media/part`. Its
    // `content-type: application/octet-stream` is not a CORS-safelisted value, so
    // the browser preflights it before sending any bytes.
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['content-type', 'authorization', 'accept'],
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
    const response = toApiError(error);
    if (!(error instanceof ApiError) && response.statusCode >= 500) {
      // A failed query is logged with the SQLSTATE and the column, table or
      // constraint it names: without them the production log is only a query.
      request.log.error(
        { err: { message: error.message, name: error.name, ...describeDatabaseError(error) } },
        'unhandled error',
      );
    }
    return sendError(reply, response);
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
  await app.register(adminRoutes);
  await app.register(publishRoutes);
  await app.register(connectionRoutes);
  await app.register(oauthRoutes);
  await app.register(invitationRoutes);

  // ffmpeg and ffprobe are OS packages, not npm dependencies: an image that
  // forgot them boots fine and only fails on the first upload. Report them once
  // at startup — which build is running, the path each binary was found at, its
  // version, and the PATH the process actually got — and expose the same result
  // on /healthz. `path: null` means the binary is not in the image at all;
  // `available: false` with a path means it is there but cannot run.
  const mediaTools = await refreshMediaTools();
  const missingMediaTools = (['ffmpeg', 'ffprobe'] as const).filter(
    (tool) => !mediaTools[tool].available,
  );
  if (missingMediaTools.length === 0) {
    app.log.info(
      {
        build: env.BUILD_REVISION,
        execPath: process.execPath,
        ffmpeg: mediaTools.ffmpeg,
        ffprobe: mediaTools.ffprobe,
        path: process.env.PATH ?? '',
      },
      'media tools ready',
    );
  } else {
    app.log.error(
      {
        build: env.BUILD_REVISION,
        execPath: process.execPath,
        missing: missingMediaTools,
        mediaTools,
        path: process.env.PATH ?? '',
      },
      `${missingMediaTools.join(' and ')} not found or not runnable: uploads cannot be inspected or rendered.`,
    );
  }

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
