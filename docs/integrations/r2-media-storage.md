# Cloudflare R2 media storage

Publishing media — the user's original upload and the per-shape renders providers download —
lives in one **private** R2 bucket. This page is the setup checklist and the reference for what
the code expects.

---

## 1. Bucket

| Setting | Value |
| --- | --- |
| Name | `kinsopa-media-temp` (any name; set it as `R2_BUCKET_NAME`) |
| Public access | **off** — no `r2.dev` URL, no custom domain |
| Location | automatic (or the closest region to the API) |

Key layout:

```
media/workspaces/<workspaceId>/assets/<assetId>/original          the user's upload
tmp/workspaces/<workspaceId>/jobs/<jobId>/<assetId>/<shape>.<ext>  a platform render
```

`media/` holds the user's own files and follows the asset retention sweep (30 days,
unreferenced only). `tmp/` holds publishing copies and is covered by the lifecycle rule below.

## 2. Lifecycle rule (required)

Add an object-expiry rule on the **`tmp/` prefix** only, deleting objects **1 day** after
creation:

- Cloudflare dashboard → R2 → `kinsopa-media-temp` → Settings → Object lifecycle rules →
  Add rule.
- Name: `kinsopa-temp-media-24h`
- Prefix: `tmp/`
- Action: Delete objects after **1 day**.

Keep `R2_TEMP_RETENTION_HOURS=24` in step with it: the API treats that age as the hard cutoff
and stops protecting an object at it. Do **not** put a lifecycle rule on `media/` — those are
the user's files.

The rule is the safety net for everything the application cannot finish on its own: a crashed
worker between upload and bookkeeping, an orphaned object from a deploy, a publish nobody ever
confirmed.

## 3. API token

Dashboard → R2 → Manage R2 API Tokens → Create API token:

- Permissions: **Object Read & Write**
- Bucket scope: `kinsopa-media-temp` only

That yields the access key id and secret. The account id is on the R2 overview page.

## 4. Environment variables

| Variable | Required | Notes |
| --- | --- | --- |
| `R2_ACCOUNT_ID` | yes | builds the endpoint |
| `R2_ACCESS_KEY_ID` | yes | token from step 3 |
| `R2_SECRET_ACCESS_KEY` | yes | token from step 3 |
| `R2_BUCKET_NAME` | yes | defaults to `kinsopa-media-temp` |
| `R2_ENDPOINT` | no | defaults to `https://<R2_ACCOUNT_ID>.r2.cloudflarestorage.com` |
| `R2_PUBLIC_URL` | no | **not used for publishing media** — kept for a future permanent public asset |
| `MEDIA_SIGNED_URL_TTL_SECONDS` | no | presigned link lifetime, default `21600` (6 h) |
| `R2_TEMP_RETENTION_HOURS` | no | default `24`; must match the lifecycle rule |
| `R2_DELETE_MAX_ATTEMPTS` | no | default `8` |
| `MEDIA_DIR` | no | local staging (parts, joined upload) and the fallback store for **uploaded originals only**; publishing media never lands here. Default `/data/media` |
| `MEDIA_TMP_DIR` | no | ffmpeg scratch, default `/tmp/kinsopa-media` |

Credentials belong in the API's secret store only, never in a file in the repository.

With them missing the API still boots and keeps **uploaded originals** under `MEDIA_DIR`, and it
logs a warning at startup. Publishing media does not fall back to that disk: a publish fails with
`Publishing media storage is not configured on this server.` (`503 media_storage_unavailable`)
before anything is rendered, and nothing is written under `tmp/` locally. That is deliberate —
provider media must be reachable by the provider, and a local copy is not.

## 5. What the code does with the bucket

- **Upload**: one `PutObject` per object, streamed from disk with `ContentLength` and
  `Cache-Control: private, no-store`. The original is stored before the row says `ready`.
- **Download by a provider**: a presigned `GetObject` URL, generated locally (no API call, no
  Class A operation), valid for the whole download window.
- **Download by us**: only when a render has to be produced (one streamed `GetObject` per new
  shape) or an adapter uploads bytes itself. A cached render costs no read at all.
- **Delete**: `DeleteObject`, idempotent — R2 answers 204 for a key that is already gone, which
  is what makes a retried cleanup safe.
- **Monitoring**: `GET /healthz` reports the store in use plus Class A / Class B operation counts
  and uploaded bytes since the process started. Cloudflare's dashboard remains the authority for
  storage size and billing.

Cost shape, deliberately: one upload per shape rather than per destination, presigning instead
of proxying provider downloads through the API, cached renders reused across destinations and
posts, and deletion as soon as the last destination is done.

## 6. Database

Migration `api/drizzle/0004_*.sql` adds:

- `media_objects` — the temporary object registry (key, workspace, asset, post, producing job,
  state `stored | deleting | deleted | failed`, attempts, `next_attempt_at`, `expires_at`,
  `last_error`, `deleted_at`).
- `media_object_refs` — one row per publishing destination holding an object (`held` or
  `released`), unique on (object, job).

`media_assets.storage_key` and `media_renders.storage_key` now hold bucket keys
(`media/…` and `tmp/…`) instead of paths. Neither table has a foreign key to a workspace for the
temporary objects on purpose: cleanup must still find an object after the post, the asset or the
workspace has been deleted.

## 7. Remaining manual steps

Production runs on **Northflank**, which this repository cannot reach: these steps are done in the
Northflank console and the Cloudflare dashboard, by hand.

1. Create the bucket, the API token and the `tmp/` lifecycle rule (sections 1–3).
2. Add the four `R2_*` values to the API service's secret/environment variables on Northflank
   (see `DEPLOY.md`), not to any file in the repository.
3. Release so the migration job (`node dist/db/migrate.js`) applies `api/drizzle/0004_*.sql`,
   then check `GET https://api.kinsopa.com/healthz`: `media.backend` must read `r2`.
4. Publish one image post and confirm in the Cloudflare dashboard that the object appears under
   `tmp/…` and disappears once the destination is done.
5. Nothing else: no CORS rule (the bucket is never called from a browser), no public domain, no
   queue, no extra service.
