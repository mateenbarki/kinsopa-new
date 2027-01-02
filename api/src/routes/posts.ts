import type { FastifyPluginAsync } from 'fastify';
import { createPostSchema, listPostsQuerySchema, updatePostSchema } from '@kinsopa/shared';
import { requestIp, requireWorkspaceAccess } from '../lib/access.js';
import {
  createPost,
  deletePost,
  duplicatePost,
  getPost,
  listPosts,
  updatePost,
} from '../services/posts.js';
import { recordAudit } from '../services/audit.js';

export const postRoutes: FastifyPluginAsync = async (app) => {
  app.get('/v1/workspaces/:workspaceId/posts', async (request) => {
    const { workspace } = await requireWorkspaceAccess(request, 'post:read');
    const query = listPostsQuerySchema.parse(request.query ?? {});
    return listPosts(workspace.id, query);
  });

  app.post('/v1/workspaces/:workspaceId/posts', async (request, reply) => {
    const { user, workspace } = await requireWorkspaceAccess(request, 'post:write');
    const body = createPostSchema.parse(request.body ?? {});

    const post = await createPost({
      workspaceId: workspace.id,
      authorUserId: user.id,
      body: body.body,
      hashtags: body.hashtags,
      socialAccountIds: body.socialAccountIds,
      postType: body.postType,
      ...(body.targets ? { targets: body.targets } : {}),
      ...(body.localMedia ? { localMedia: body.localMedia } : {}),
      ...(body.scheduledAt ? { scheduledAt: new Date(body.scheduledAt) } : {}),
      ...(body.timeZone ? { timeZone: body.timeZone } : {}),
    });

    await recordAudit({
      workspaceId: workspace.id,
      actorUserId: user.id,
      action: 'post.create',
      targetType: 'post',
      targetId: post.id,
      ip: requestIp(request),
    });

    return reply.code(201).send({ post });
  });

  app.get('/v1/workspaces/:workspaceId/posts/:postId', async (request) => {
    const { workspace } = await requireWorkspaceAccess(request, 'post:read');
    const { postId } = request.params as { postId: string };
    return { post: await getPost(workspace.id, postId) };
  });

  app.patch('/v1/workspaces/:workspaceId/posts/:postId', async (request) => {
    const { workspace } = await requireWorkspaceAccess(request, 'post:write');
    const { postId } = request.params as { postId: string };
    const body = updatePostSchema.parse(request.body ?? {});
    return {
      post: await updatePost({
        workspaceId: workspace.id,
        postId,
        ...(body.body !== undefined ? { body: body.body } : {}),
        ...(body.hashtags !== undefined ? { hashtags: body.hashtags } : {}),
        ...(body.socialAccountIds !== undefined ? { socialAccountIds: body.socialAccountIds } : {}),
        ...(body.postType !== undefined ? { postType: body.postType } : {}),
        ...(body.targets !== undefined ? { targets: body.targets } : {}),
        ...(body.localMedia !== undefined ? { localMedia: body.localMedia } : {}),
        ...(body.scheduledAt !== undefined
          ? { scheduledAt: body.scheduledAt ? new Date(body.scheduledAt) : null }
          : {}),
        ...(body.timeZone !== undefined ? { timeZone: body.timeZone } : {}),
      }),
    };
  });

  app.delete('/v1/workspaces/:workspaceId/posts/:postId', async (request, reply) => {
    const { user, workspace } = await requireWorkspaceAccess(request, 'post:delete');
    const { postId } = request.params as { postId: string };
    await deletePost(workspace.id, postId);

    await recordAudit({
      workspaceId: workspace.id,
      actorUserId: user.id,
      action: 'post.delete',
      targetType: 'post',
      targetId: postId,
      ip: requestIp(request),
    });

    return reply.code(204).send();
  });

  app.post('/v1/workspaces/:workspaceId/posts/:postId/duplicate', async (request, reply) => {
    const { user, workspace } = await requireWorkspaceAccess(request, 'post:write');
    const { postId } = request.params as { postId: string };
    const post = await duplicatePost({
      workspaceId: workspace.id,
      postId,
      authorUserId: user.id,
    });
    return reply.code(201).send({ post });
  });
};
