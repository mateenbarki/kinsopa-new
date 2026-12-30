# Publishing engine and the adapter contract

Everything between "Publish now" and "the post is live on six accounts". None of this is
built yet; the tables, statuses and queue bootstrap are.

---

## 1. Tables you already have

| Table | Columns that matter |
| --- | --- |
| `post_variants` | `body`, `hashtags`, `link_url`, `alt_text`, `media` (jsonb), `options` (jsonb), `status`, `remote_url`, `remote_container_id`, `error_code`, `error_message`, `customized`, `is_original` |
| `publish_jobs` | `variant_id`, `social_account_id`, `idempotency_key` (unique), `status`, `attempts`, `max_attempts`, `next_run_at`, `last_error_code`, `last_error_message` |
| `publish_attempts` | `job_id`, `attempt_no`, `started_at`, `finished_at`, `outcome`, `error_code`, `error_message`, `provider_ref` |
| `usage_records` | `kind`, `source_id` (post id, unique), `quantity` — one publish counts once per post, not per account |

Statuses already exist as enums: variant `draft | queued | publishing | processing |
published | failed | needs_review`, job `queued | running | succeeded | failed |
needs_review | cancelled`, attempt outcome `succeeded | failed | needs_review | unknown`.

`derivePostStatus()` in `shared/src/index.ts` turns variant statuses into the post status
(`draft`, `queued`, `publishing`, `processing`, `published`, `partially_published`, `failed`,
`needs_review`). Do not set a post status by hand.

## 2. The adapter interface

Create `api/src/adapters/<platform>.ts`:

```ts
export interface AdapterContext {
  account: { id: string; externalId: string; displayName: string; metadata: Record<string, unknown> };
  token: string;                 // decrypted, short-lived in memory
  options: Record<string, unknown>; // variant.options (visibility, board, privacy…)
  media: PreparedMedia[];        // see media-relay.md
  body: string;
  hashtags: string[];
  linkUrl: string | null;
  altText: string | null;
}

export interface PublishResult {
  state: 'published' | 'processing' | 'failed' | 'needs_review';
  remoteUrl?: string;            // the live post link, shown in Posts
  containerId?: string;          // saved to post_variants.remote_container_id
  errorCode?: string;
  errorMessage?: string;         // user-safe, never a raw provider body
  retryable?: boolean;
}

export interface PlatformAdapter {
  key: PlatformKey;
  /** Fails the variant before any network call when content is impossible here. */
  validate(ctx: AdapterContext): FieldError[];
  publish(ctx: AdapterContext): Promise<PublishResult>;
  /** For asynchronous providers: poll a container until it is ready or failed. */
  getStatus?(ctx: AdapterContext, containerId: string): Promise<PublishResult>;
  /** Returns a fresh token bundle, or throws `ReconnectRequired`. */
  refreshToken(bundle: TokenBundle): Promise<TokenBundle>;
  /** Best-effort revoke at the provider when the user disconnects. */
  revoke?(bundle: TokenBundle): Promise<void>;
}
```

`validate()` must use the shared rules first (`validateVariantContent`), then add only what
is platform-specific and needs the live account (a TikTok creator's max duration, a
Pinterest board list, a YouTube channel's upload allowance).

Register adapters in one map, `api/src/adapters/index.ts`, so the engine can look one up by
`PlatformKey`. A platform with no adapter is never publishable, even if `live` is true.

## 3. Submit a publish

`POST /v1/workspaces/:workspaceId/posts/:postId/publish` (to build)

1. `requireWorkspaceAccess(request, 'post:publish')` and check the subscription/plan
   (`services/limits.ts`) plus the account limit.
2. Load the post and its variants. Reject if any selected variant fails validation; return
   field errors so the composer can highlight them.
3. In one transaction, per selected variant:
   - set `status = 'queued'`
   - insert a `publish_jobs` row with
     `idempotency_key = '${postId}:${variantId}:${attemptEpoch}'`, `status = 'queued'`,
     `next_run_at = now()`
   - the unique index on `idempotency_key` makes a double-click a no-op
4. Set the post status from `derivePostStatus()`.
5. Record usage once: `usage_records(kind='publish', source_id=postId)` — the unique index
   makes a retry not double-count.
6. Return `202` with the variant ids; the UI polls `GET …/posts/:postId` for progress.

If `QUEUE_ENABLED=0`, either refuse the publish with "Publishing is not enabled" or run the
job inline for development — but never report success without doing the work.

## 4. The worker

Start pg-boss (`api/src/jobs/queue.ts`) and register `publish.variant`:

```ts
await boss.work('publish.variant', { teamSize: 4, teamConcurrency: 2 }, async (job) => {
  // 1. claim the publish_jobs row: status 'queued' → 'running' (WHERE status='queued')
  // 2. open an attempt row (attempt_no = job.attempts + 1, started_at = now)
  // 3. token = await accessTokenFor(accountId)   // refreshes if needed
  // 4. result = await adapter.publish(ctx)
  // 5. persist: variant status, remote_url, container_id, error fields
  // 6. attempt outcome: succeeded | failed | needs_review | unknown
  // 7. job status: succeeded | failed (retry scheduled) | needs_review | cancelled
});
```

Rules:

- **One job per account.** A failure in one job never touches another. The post status
  becomes `partially_published`, which is a normal outcome, not an error state.
- **Claim with a conditional update**, not a read-then-write, so two workers cannot run the
  same job.
- **Resume asynchronous providers.** Save `remote_container_id` before polling, so a restart
  can continue with `getStatus()` instead of reposting. Instagram, Threads, TikTok and
  YouTube all need this.
- **Retry only clearly temporary errors** (HTTP 429, 5xx, network timeout *before* the
  request was accepted). Max 3 attempts with exponential backoff + jitter in `next_run_at`
  (e.g. 30s, 2m, 10m).
- **Unknown outcomes are never retried.** If a request may have reached the provider but we
  never saw the response (timeout after send), set the variant to `needs_review`, keep the
  container id, and check the platform for the post before telling the user anything. The
  product rule is explicit: never auto-retry an unknown outcome, and never double-post.
- **Manual retry** targets `failed` variants only and creates a new job with a new
  idempotency key. `needs_review` is resolved by a person, then marked manually.
- **Rate limits.** Enforce `PLATFORM_CAPABILITIES[key].limits.postsPer24h` by counting
  published variants in the last 24h before queueing; refuse with a clear message rather
  than letting the provider 429 mid-publish.

## 5. Status mapping per platform

Each adapter maps provider states to our five, and the mapping belongs in its file:

| Provider state | Our state |
| --- | --- |
| Accepted and live | `published` (+ `remote_url`) |
| Accepted, provider still processing | `processing` (+ `container_id`) |
| Rejected permanently (bad media, policy, auth) | `failed` (+ `error_code`, user-safe message) |
| Possibly accepted, no confirmation | `needs_review` |
| Auth revoked | `failed` + account `reconnect_needed` |

## 6. What the user sees

- Publish confirmation listing every account before anything is sent.
- Live progress per account: queued → publishing → processing → published / failed, with the
  live link or the reason and a Retry button.
- Publishing continues if the tab closes (it is server-side); warn before closing during an
  upload.
- Home surfaces failures and expired connections first.
- Posts shows per-account status, live link, error, retry and "Use again" (text only; media
  must be re-uploaded because we never store it).

## 7. Tests to write with the engine

- Double submit creates one job and one provider call (idempotency key).
- One failing account leaves the others published; post is `partially_published`.
- A timeout after send yields `needs_review` and no retry.
- A 429 retries up to 3 times and then fails.
- An unconfigured or non-`live` platform cannot be queued at all.
- A revoked token marks the account `reconnect_needed` and fails the variant once.
- Media is deleted after the last variant finishes, including on failure and expiry.
- Workspace A cannot publish to workspace B's account (tenant isolation).
