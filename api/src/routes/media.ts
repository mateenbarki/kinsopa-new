/**
 * Media routes.
 *
 * Three of them are signed-link endpoints with no session: the browser PUTs the
 * bytes of one part to `/v1/media/part` and GETs a stored file from
 * `/v1/media/:assetId`, and TikTok GETs a photo from `/v1/media/relay/…`. The signed, expiring token *is* the credential
 * there, so those routes never call `requireWorkspaceAccess`.
 */

import { randomUUID } from 'node:crypto';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { startUploadSchema } from '@kinsopa/shared';
import { sendStoredFile } from '../media/send.js';
import { requireWorkspaceAccess } from '../lib/access.js';
import { badRequest, forbidden } from '../lib/errors.js';
import {
  appendPart,
  completeUpload,
  createUploadSession,
  deleteAsset,
  listAssets,
  mediaLimits,
  partSizeBytes,
  resumeUploadSession,
  storedFile,
  storedMediaFor,
} from '../services/media.js';
import { diagnosticEvent, runUploadStep } from '../media/diagnostics.js';
import { encodePartToken, verifyMediaToken, verifyPartToken, verifyRelayToken } from '../media/sign.js';

/** HEAD is named, because Fastify's own answer to it reports a length of zero. */
const GET_AND_HEAD = ['GET', 'HEAD'];

type ParserDone = (error: Error | null, body?: unknown) => void;

export const mediaRoutes: FastifyPluginAsync = async (app) => {
  const partLimit = partSizeBytes();

  /**
   * A part is raw bytes, up to UPLOAD_PART_MB — far above the 1 MB JSON limit
   * the rest of the API uses. Registered inside this plugin, so only these
   * routes parse bodies this way.
   */
  const bufferParser = (_request: FastifyRequest, body: Buffer, done: ParserDone): void => {
    done(null, body);
  };
  const parserOptions = { parseAs: 'buffer' as const, bodyLimit: partLimit + 1024 };
  app.addContentTypeParser(
    [
      'application/octet-stream',
      'binary/octet-stream',
      'image/jpeg',
      'image/png',
      'image/webp',
      'image/gif',
      'image/heic',
      'video/mp4',
      'video/quicktime',
      'video/webm',
    ],
    parserOptions,
    bufferParser,
  );
  // Anything else that is not JSON still arrives as bytes: the token, not the
  // content type, decides whether the part is accepted.
  app.addContentTypeParser('*', parserOptions, bufferParser);

  app.post('/v1/workspaces/:workspaceId/media', async (request, reply) => {
    const { workspaceId } = request.params as { workspaceId: string };
    // The asset id, chosen here so that even a refused upload has an id to trace.
    const uploadId = randomUUID();
    const session = await runUploadStep(
      {
        step: 'session',
        uploadId,
        workspaceId,
        requestId: request.id,
        log: request.log,
        successStatus: 201,
      },
      async () => {
        const { user, workspace } = await requireWorkspaceAccess(request, 'post:write');
        diagnosticEvent('upload.validation_started');
        const body = startUploadSchema.parse(request.body ?? {});
        return createUploadSession({
          assetId: uploadId,
          workspaceId: workspace.id,
          userId: user.id,
          fileName: body.fileName,
          mimeType: body.mimeType,
          sizeBytes: body.sizeBytes,
          kind: body.kind,
        });
      },
    );

    return reply.code(201).send(session);
  });

  app.put(
    '/v1/media/part',
    {
      bodyLimit: partLimit + 1024,
      // Tighter than the global limit: parts are the cheapest way to hammer us.
      config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
    },
    async (request, reply) => {
      const query = (request.query ?? {}) as Record<string, string | undefined>;
      const claims = {
        assetId: query.assetId ?? '',
        part: Number(query.part),
        exp: Number(query.exp),
        sig: query.sig ?? '',
      };

      await runUploadStep(
        {
          step: 'part',
          // Bounded: until the signature is checked this is whatever the caller sent.
          uploadId: claims.assetId.slice(0, 36),
          partNumber: claims.part,
          requestId: request.id,
          log: request.log,
          successStatus: 200,
          trusted: verifyPartToken(claims),
        },
        async () => {
          const token = encodePartToken(claims);
          if (!Buffer.isBuffer(request.body)) {
            throw badRequest('Send the part as raw bytes (application/octet-stream).');
          }
          await appendPart({ token, body: request.body });
        },
      );
      return reply.code(200).send({ ok: true });
    },
  );

  app.post('/v1/workspaces/:workspaceId/media/:mediaId/complete', async (request) => {
    const { workspaceId, mediaId } = request.params as { workspaceId: string; mediaId: string };
    const asset = await runUploadStep(
      {
        step: 'complete',
        uploadId: mediaId,
        workspaceId,
        requestId: request.id,
        log: request.log,
        successStatus: 200,
      },
      async () => {
        const { workspace } = await requireWorkspaceAccess(request, 'post:write');
        return completeUpload({ workspaceId: workspace.id, assetId: mediaId });
      },
    );
    return { asset };
  });

  /** Fresh links for the parts an interrupted upload still misses. */
  app.get('/v1/workspaces/:workspaceId/media/:mediaId/upload', async (request) => {
    const { workspace } = await requireWorkspaceAccess(request, 'post:write');
    const { mediaId } = request.params as { mediaId: string };
    return resumeUploadSession(workspace.id, mediaId);
  });

  /** A stored file's details and a link to it, for a conversion in the browser. */
  app.get('/v1/workspaces/:workspaceId/media/:mediaId/source', async (request) => {
    const { workspace } = await requireWorkspaceAccess(request, 'post:write');
    const { mediaId } = request.params as { mediaId: string };
    return storedMediaFor(workspace.id, mediaId);
  });

  app.get('/v1/workspaces/:workspaceId/media/limits', async (request) => {
    await requireWorkspaceAccess(request, 'post:read');
    return mediaLimits();
  });

  app.get('/v1/workspaces/:workspaceId/media', async (request) => {
    const { workspace } = await requireWorkspaceAccess(request, 'post:read');
    return { assets: await listAssets(workspace.id, 40) };
  });

  app.delete('/v1/workspaces/:workspaceId/media/:mediaId', async (request, reply) => {
    const { workspace } = await requireWorkspaceAccess(request, 'post:delete');
    const { mediaId } = request.params as { mediaId: string };
    await deleteAsset(workspace.id, mediaId);
    return reply.code(204).send();
  });

  /**
   * Signed file delivery for the app itself: previews, and stored files the browser is
   * about to convert. No session: a valid, unexpired signature for this asset is the
   * whole authorisation. The bytes are streamed out of the media store, so the object
   * itself stays private and the API never buffers a video.
   */
  app.route({
    method: GET_AND_HEAD,
    url: '/v1/media/:assetId',
    handler: async (request, reply) => {
      const { assetId } = request.params as { assetId: string };
      const query = (request.query ?? {}) as Record<string, string | undefined>;
      const exp = Number(query.exp);
      if (!verifyMediaToken({ assetId, variant: query.variant ?? '', exp, sig: query.sig ?? '' })) {
        throw forbidden('That media link is invalid or has expired.');
      }
      return sendStoredFile(request, reply, await storedFile(assetId));
    },
  });

  /**
   * Photos for TikTok, on the API's own domain. TikTok's servers send no cookie and
   * follow no redirect, so the signature is the authorisation and the bytes are streamed
   * from the bucket. It covers the workspace and the file, and both are looked up again.
   */
  app.route({
    method: GET_AND_HEAD,
    url: '/v1/media/relay/:workspaceId/:assetId',
    // One carousel is up to 35 photos, and every post comes from the same few addresses.
    config: { rateLimit: { max: 1200, timeWindow: '1 minute' } },
    handler: async (request, reply) => {
      const { workspaceId, assetId } = request.params as { workspaceId: string; assetId: string };
      const query = (request.query ?? {}) as Record<string, string | undefined>;
      const exp = Number(query.exp);
      if (!verifyRelayToken({ workspaceId, assetId, exp, sig: query.sig ?? '' })) {
        throw forbidden('That media link is invalid or has expired.');
      }
      return sendStoredFile(request, reply, await storedFile(assetId, workspaceId));
    },
  });
};
