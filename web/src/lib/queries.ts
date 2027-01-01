import { useCallback } from 'react';
import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
} from '@tanstack/react-query';
import type {
  InvitationDTO,
  MeDTO,
  MediaAssetDTO,
  MemberDTO,
  PlanDTO,
  PlatformStatusDTO,
  PostDTO,
  SocialAccountDTO,
  UsageDTO,
} from '@kinsopa/shared';
import { apiRequest, type RequestOptions } from './api';
import { useAuthState } from './auth';

export function useApi() {
  const { getToken, isLoaded, isSignedIn } = useAuthState();
  return useCallback(
    async <T,>(path: string, options: RequestOptions = {}): Promise<T> => {
      let token = await getToken();
      // Clerk can restore the session a moment after it reports a signed-in user,
      // and a request without the token comes back 401. One short retry keeps that
      // race from signing anyone out.
      if (!token && isLoaded && isSignedIn) {
        await new Promise((resolve) => setTimeout(resolve, 300));
        token = await getToken();
      }
      return apiRequest<T>(path, { ...options, token });
    },
    [getToken, isLoaded, isSignedIn],
  );
}

export function useMe(enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: ['me'],
    queryFn: () => api<MeDTO>('/v1/me'),
    enabled,
  });
}

export function usePlatforms() {
  const api = useApi();
  return useQuery({
    queryKey: ['platforms'],
    queryFn: () => api<{ platforms: PlatformStatusDTO[] }>('/v1/platforms'),
    staleTime: 60_000,
  });
}

export function usePlans() {
  const api = useApi();
  return useQuery({
    queryKey: ['plans'],
    queryFn: () => api<{ plans: PlanDTO[] }>('/v1/plans'),
    staleTime: 5 * 60_000,
  });
}

export interface WorkspaceDetail {
  workspace: {
    id: string;
    name: string;
    slug: string;
    planKey: string;
    createdAt: string;
  };
  plan: { key: string; name: string; accountLimit: number; userLimit: number; publishesPerMonth: number | null };
  usage: UsageDTO;
}

export function useWorkspace(workspaceId: string | null) {
  const api = useApi();
  return useQuery({
    queryKey: ['workspace', workspaceId],
    queryFn: () => api<WorkspaceDetail>(`/v1/workspaces/${workspaceId}`),
    enabled: Boolean(workspaceId),
  });
}

export interface PostsFilters {
  status: 'all' | 'draft' | 'scheduled' | 'published' | 'failed';
  platform?: string;
  q?: string;
}

/**
 * Publishing runs in the API's worker, so a post that is mid-flight changes on
 * the server, not in this tab. While anything is queued, publishing or
 * processing, the list re-reads itself so the per-target result appears without
 * a manual refresh; once everything settles the polling stops.
 */
const PUBLISH_POLL_MS = 4000;

function postInFlight(post: PostDTO): boolean {
  return post.variants.some(
    (variant) =>
      variant.status === 'queued' ||
      variant.status === 'publishing' ||
      variant.status === 'processing',
  );
}

export function usePosts(workspaceId: string | null, filters: PostsFilters) {
  const api = useApi();
  const params = new URLSearchParams({ status: filters.status, limit: '30' });
  if (filters.platform) params.set('platform', filters.platform);
  if (filters.q) params.set('q', filters.q);

  return useQuery({
    queryKey: ['posts', workspaceId, filters.status, filters.platform ?? '', filters.q ?? ''],
    queryFn: () =>
      api<{ posts: PostDTO[]; nextCursor: string | null }>(
        `/v1/workspaces/${workspaceId}/posts?${params.toString()}`,
      ),
    enabled: Boolean(workspaceId),
    refetchInterval: (query) =>
      query.state.data?.posts.some(postInFlight) ? PUBLISH_POLL_MS : false,
  });
}

export function usePost(workspaceId: string | null, postId: string | null) {
  const api = useApi();
  return useQuery({
    queryKey: ['post', workspaceId, postId],
    queryFn: () => api<{ post: PostDTO }>(`/v1/workspaces/${workspaceId}/posts/${postId}`),
    enabled: Boolean(workspaceId && postId),
    refetchInterval: (query) =>
      query.state.data?.post && postInFlight(query.state.data.post) ? PUBLISH_POLL_MS : false,
  });
}

export function useUpdatePost(workspaceId: string | null, postId: string | null) {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { body?: string; socialAccountIds?: string[]; postType?: string }) =>
      api<{ post: PostDTO }>(`/v1/workspaces/${workspaceId}/posts/${postId}`, {
        method: 'PATCH',
        body: input,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['posts', workspaceId] });
      void queryClient.invalidateQueries({ queryKey: ['post', workspaceId, postId] });
    },
  });
}

export function useConnections(workspaceId: string | null) {
  const api = useApi();
  return useQuery({
    queryKey: ['connections', workspaceId],
    queryFn: () =>
      api<{ accounts: SocialAccountDTO[]; groups: { id: string; name: string; accountIds: string[] }[] }>(
        `/v1/workspaces/${workspaceId}/connections`,
      ),
    enabled: Boolean(workspaceId),
  });
}

export function useMembers(workspaceId: string | null, enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: ['members', workspaceId],
    queryFn: () => api<{ members: MemberDTO[] }>(`/v1/workspaces/${workspaceId}/members`),
    enabled: Boolean(workspaceId) && enabled,
  });
}

export function useInvitations(workspaceId: string | null, enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: ['invitations', workspaceId],
    queryFn: () => api<{ invitations: InvitationDTO[] }>(`/v1/workspaces/${workspaceId}/invitations`),
    enabled: Boolean(workspaceId) && enabled,
  });
}

export function useCreateWorkspace() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (name: string) =>
      api<{ workspace: { id: string; name: string; slug: string } }>('/v1/workspaces', {
        method: 'POST',
        body: { name },
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['me'] });
    },
  });
}

export function useCreatePost(workspaceId: string | null) {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { body: string; socialAccountIds?: string[]; postType?: string }) =>
      api<{ post: PostDTO }>(`/v1/workspaces/${workspaceId}/posts`, {
        method: 'POST',
        body: {
          body: input.body,
          socialAccountIds: input.socialAccountIds ?? [],
          ...(input.postType ? { postType: input.postType } : {}),
        },
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['posts', workspaceId] });
    },
  });
}

export function useDeletePost(workspaceId: string | null) {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (postId: string) =>
      api<void>(`/v1/workspaces/${workspaceId}/posts/${postId}`, { method: 'DELETE' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['posts', workspaceId] });
    },
  });
}

export function useDuplicatePost(workspaceId: string | null) {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (postId: string) =>
      api<{ post: PostDTO }>(`/v1/workspaces/${workspaceId}/posts/${postId}/duplicate`, {
        method: 'POST',
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['posts', workspaceId] });
    },
  });
}

export function useRenameWorkspace(workspaceId: string | null) {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (name: string) =>
      api<{ workspace: { id: string; name: string } }>(`/v1/workspaces/${workspaceId}`, {
        method: 'PATCH',
        body: { name },
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['workspace', workspaceId] });
      void queryClient.invalidateQueries({ queryKey: ['me'] });
    },
  });
}

export function useDeleteWorkspace(workspaceId: string | null) {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api<void>(`/v1/workspaces/${workspaceId}`, { method: 'DELETE' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['me'] });
    },
  });
}

export function useInviteMember(workspaceId: string | null) {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { email: string; role: 'admin' | 'editor' | 'viewer' }) =>
      api<{ invitation: InvitationDTO }>(`/v1/workspaces/${workspaceId}/invitations`, {
        method: 'POST',
        body: input,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['invitations', workspaceId] });
    },
  });
}

export function useRevokeInvitation(workspaceId: string | null) {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (invitationId: string) =>
      api<void>(`/v1/workspaces/${workspaceId}/invitations/${invitationId}`, {
        method: 'DELETE',
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['invitations', workspaceId] });
    },
  });
}

export function useUpdateMemberRole(workspaceId: string | null) {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { userId: string; role: 'admin' | 'editor' | 'viewer' }) =>
      api<{ ok: true }>(`/v1/workspaces/${workspaceId}/members/${input.userId}`, {
        method: 'PATCH',
        body: { role: input.role },
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['members', workspaceId] });
    },
  });
}

export function useRemoveMember(workspaceId: string | null) {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (userId: string) =>
      api<void>(`/v1/workspaces/${workspaceId}/members/${userId}`, { method: 'DELETE' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['members', workspaceId] });
    },
  });
}

export function useDisconnectAccount(workspaceId: string | null) {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (accountId: string) =>
      api<void>(`/v1/workspaces/${workspaceId}/connections/${accountId}`, { method: 'DELETE' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['connections', workspaceId] });
    },
  });
}

/**
 * Asks the API for a platform's authorize URL. The browser cannot send the
 * session token on a top-level navigation, so the redirect happens afterwards.
 */
export function useStartConnection(workspaceId: string | null) {
  const api = useApi();
  return useMutation({
    mutationFn: (input: { platform: string; redirectTo?: string }) =>
      api<{ authorizeUrl: string }>(
        `/v1/workspaces/${workspaceId}/connections/${input.platform}/start`,
        { method: 'POST', body: { redirectTo: input.redirectTo } },
      ),
  });
}

export function useDeleteAccount(): UseMutationResult<void, Error, string> {
  const api = useApi();
  return useMutation({
    mutationFn: (confirm: string) =>
      api<void>('/v1/me', { method: 'DELETE', body: { confirm } }),
  });
}

export function useAcceptInvitation() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (token: string) =>
      api<{ workspaceId: string }>(`/v1/invitations/${token}/accept`, { method: 'POST' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['me'] });
    },
  });
}

export function useInvitationPreview(token: string | undefined) {
  const api = useApi();
  const { isSignedIn, isLoaded } = useAuthState();
  return useQuery({
    queryKey: ['invitation', token],
    queryFn: () =>
      api<{
        invitation: {
          workspaceName: string;
          email: string;
          role: string;
          expiresAt: string;
          expired: boolean;
          accepted: boolean;
          matchesSignedInEmail: boolean;
        };
      }>(`/v1/invitations/${token}`),
    enabled: Boolean(token) && isLoaded && isSignedIn,
    retry: false,
  });
}

export function useCreateAccountGroup(workspaceId: string) {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { name: string; accountIds: string[] }) =>
      api<{ group: { id: string } }>(`/v1/workspaces/${workspaceId}/account-groups`, {
        method: 'POST',
        body: input,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['connections', workspaceId] });
    },
  });
}

export function useDeleteAccountGroup(workspaceId: string) {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (groupId: string) =>
      api<void>(`/v1/workspaces/${workspaceId}/account-groups/${groupId}`, { method: 'DELETE' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['connections', workspaceId] });
    },
  });
}

/** One account's part of a post, as the composer and the publish route send it. */
export interface PublishTargetPayload {
  socialAccountId: string;
  body: string;
  hashtags: string[];
  media: { assetId: string; fit: 'crop' | 'pad' | null }[];
  options: Record<string, unknown>;
}

export interface PublishPostPayload {
  postType: string;
  body: string;
  hashtags: string[];
  targets: PublishTargetPayload[];
  scheduledAt?: string | null;
  timeZone?: string;
}

/**
 * Saves the whole composer state as a draft, including the files. Used by both
 * "Save to drafts" and as the first half of publishing a brand-new post.
 */
export function useSavePost(workspaceId: string | null, postId: string | null) {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: PublishPostPayload) =>
      postId
        ? api<{ post: PostDTO }>(`/v1/workspaces/${workspaceId}/posts/${postId}`, {
            method: 'PATCH',
            body: payload,
          })
        : api<{ post: PostDTO }>(`/v1/workspaces/${workspaceId}/posts`, {
            method: 'POST',
            body: payload,
          }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['posts', workspaceId] });
      void queryClient.invalidateQueries({ queryKey: ['post', workspaceId, postId] });
    },
  });
}

/** Validates, saves and queues one post for every target. */
export function usePublishPost(workspaceId: string | null) {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { postId: string; payload: PublishPostPayload }) =>
      api<{ post: PostDTO }>(`/v1/workspaces/${workspaceId}/posts/${input.postId}/publish`, {
        method: 'POST',
        body: input.payload,
      }),
    onSuccess: (_result, input) => {
      void queryClient.invalidateQueries({ queryKey: ['posts', workspaceId] });
      void queryClient.invalidateQueries({ queryKey: ['post', workspaceId, input.postId] });
    },
  });
}

/** Retries only the targets that failed, never the ones that already published. */
export function useRetryTargets(workspaceId: string | null) {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { postId: string; variantIds?: string[] }) =>
      api<{ post: PostDTO }>(`/v1/workspaces/${workspaceId}/posts/${input.postId}/retry`, {
        method: 'POST',
        body: input.variantIds ? { variantIds: input.variantIds } : {},
      }),
    onSuccess: (_result, input) => {
      void queryClient.invalidateQueries({ queryKey: ['posts', workspaceId] });
      void queryClient.invalidateQueries({ queryKey: ['post', workspaceId, input.postId] });
    },
  });
}

/** Cancels the targets that have not started yet. */
export function useCancelPost(workspaceId: string | null) {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (postId: string) =>
      api<{ post: PostDTO }>(`/v1/workspaces/${workspaceId}/posts/${postId}/cancel`, {
        method: 'POST',
      }),
    onSuccess: (_result, postId) => {
      void queryClient.invalidateQueries({ queryKey: ['posts', workspaceId] });
      void queryClient.invalidateQueries({ queryKey: ['post', workspaceId, postId] });
    },
  });
}

/** Records the user's crop/pad decision for one file on one platform. */
export function useSetTargetFit(workspaceId: string | null, postId: string | null) {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { variantId: string; assetId: string; fit: 'crop' | 'pad' | null }) =>
      api<{ post: PostDTO }>(
        `/v1/workspaces/${workspaceId}/posts/${postId}/targets/${input.variantId}/media/${input.assetId}/fit`,
        { method: 'POST', body: { fit: input.fit } },
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['post', workspaceId, postId] });
    },
  });
}

/** Media already uploaded to this workspace, offered when reusing a file. */
export function useMediaAssets(workspaceId: string | null, enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: ['media', workspaceId],
    queryFn: () => api<{ assets: MediaAssetDTO[] }>(`/v1/workspaces/${workspaceId}/media`),
    enabled: Boolean(workspaceId) && enabled,
    staleTime: 30_000,
  });
}
