import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { platformLabel, publishPostSchema } from '@kinsopa/shared';
import { ApiError } from '../lib/errors.js';
import { requestIp, requireWorkspaceAccess } from '../lib/access.js';
import { getPost } from '../services/posts.js';
import { recordAudit } from '../services/audit.js';
import {
  cancelPost,
  enqueuePublish,
  replaceTargetMedia,
  retryTargets,
  saveTargets,
  setMediaFit,
  validateTargets,
} from '../publish/engine.js';

/**
 * The publishing endpoints the composer and the posts page call.
 *
 * Order matters on publish: the targets are checked first (so a bad caption or
 * an impossible file comes back as field errors, not as a failed job), then
 * saved, then queued. Queueing is what a double click cannot repeat, because the
 * job's idempotency key comes from the variant's own state.
 */

const retrySchema = z.object({
  variantIds: z.array(z.uuid()).max(75).optional(),
});

const fitSchema = z.object({
  fit: z.enum(['crop', 'pad']).nullable(),
});

const targetMediaSchema = z.object({
  media: z
    .array(z.object({ assetId: z.uuid(), fit: z.enum(['crop', 'pad']).nullable().optional() }))
    .min(1)
    .max(35),
});

export const publishRoutes: FastifyPluginAsync = async (app) => {
  app.post('/v1/workspaces/:workspaceId/posts/:postId/publish', async (request, reply) => {
    const { user, workspace } = await requireWorkspaceAccess(request, 'post:write');
    const { postId } = request.params as { postId: string };
    const body = publishPostSchema.parse(request.body ?? {});
    const scheduledAt = body.scheduledAt ? new Date(body.scheduledAt) : null;

    const problems = await validateTargets({
      workspaceId: workspace.id,
      postType: body.postType,
      targets: body.targets,
    });

    if (problems.length > 0) {
      const fields = problems.flatMap((problem) =>
        problem.issues.map((issue) => ({
          field: `targets.${problem.accountId}`,
          message: `${platformLabel(problem.platform)}: ${issue.message}`,
        })),
      );
      throw new ApiError(
        422,
        'targets_invalid',
        'Some accounts cannot publish this post yet.',
        fields,
      );
    }

    await saveTargets({
      workspaceId: workspace.id,
      postId,
      postType: body.postType,
      body: body.body,
      hashtags: body.hashtags,
      targets: body.targets,
      scheduledAt,
      timeZone: body.timeZone ?? null,
    });

    await enqueuePublish({ workspaceId: workspace.id, postId, scheduledAt });

    await recordAudit({
      workspaceId: workspace.id,
      actorUserId: user.id,
      action: 'post.publish',
      targetType: 'post',
      targetId: postId,
      metadata: {
        postType: body.postType,
        accounts: body.targets.length,
        scheduled: scheduledAt !== null,
      },
      ip: requestIp(request),
    });

    return reply.code(202).send({ post: await getPost(workspace.id, postId) });
  });

  app.post('/v1/workspaces/:workspaceId/posts/:postId/retry', async (request, reply) => {
    const { user, workspace } = await requireWorkspaceAccess(request, 'post:write');
    const { postId } = request.params as { postId: string };
    const body = retrySchema.parse(request.body ?? {});

    await retryTargets({
      workspaceId: workspace.id,
      postId,
      ...(body.variantIds ? { variantIds: body.variantIds } : {}),
    });

    await recordAudit({
      workspaceId: workspace.id,
      actorUserId: user.id,
      action: 'post.retry',
      targetType: 'post',
      targetId: postId,
      metadata: { variants: body.variantIds?.length ?? 0 },
      ip: requestIp(request),
    });

    return reply.code(202).send({ post: await getPost(workspace.id, postId) });
  });

  app.post('/v1/workspaces/:workspaceId/posts/:postId/cancel', async (request, reply) => {
    const { user, workspace } = await requireWorkspaceAccess(request, 'post:write');
    const { postId } = request.params as { postId: string };

    await cancelPost({ workspaceId: workspace.id, postId });

    await recordAudit({
      workspaceId: workspace.id,
      actorUserId: user.id,
      action: 'post.cancel',
      targetType: 'post',
      targetId: postId,
      ip: requestIp(request),
    });

    return reply.code(200).send({ post: await getPost(workspace.id, postId) });
  });

  app.post(
    '/v1/workspaces/:workspaceId/posts/:postId/targets/:variantId/media/:assetId/fit',
    async (request) => {
      const { workspace } = await requireWorkspaceAccess(request, 'post:write');
      const { postId, variantId, assetId } = request.params as {
        postId: string;
        variantId: string;
        assetId: string;
      };
      const body = fitSchema.parse(request.body ?? {});

      await setMediaFit({
        workspaceId: workspace.id,
        postId,
        variantId,
        assetId,
        fit: body.fit,
      });

      return { post: await getPost(workspace.id, postId) };
    },
  );

  // Files a browser prepared from stored ones that the platform would have refused.
  app.put(
    '/v1/workspaces/:workspaceId/posts/:postId/targets/:variantId/media',
    async (request) => {
      const { workspace } = await requireWorkspaceAccess(request, 'post:write');
      const { postId, variantId } = request.params as { postId: string; variantId: string };
      const body = targetMediaSchema.parse(request.body ?? {});
      await replaceTargetMedia({ workspaceId: workspace.id, postId, variantId, media: body.media });
      return { post: await getPost(workspace.id, postId) };
    },
  );

  // The posts page polls this while a post is publishing.
  app.get('/v1/workspaces/:workspaceId/posts/:postId/status', async (request) => {
    const { workspace } = await requireWorkspaceAccess(request, 'post:read');
    const { postId } = request.params as { postId: string };
    return { post: await getPost(workspace.id, postId) };
  });
};
