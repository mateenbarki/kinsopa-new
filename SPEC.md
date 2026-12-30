# Kinsopa — Product & Engineering Specification

**kinsopa.com** — "Your content. Everywhere."

A multi-tenant SaaS where a user connects social accounts, creates one post, adjusts it
per platform, and publishes to all of them at once.

> This file is the source of truth for the product. It was supplied by the product owner
> and is reproduced here in full. Only the "Build status" table below is engineering
> bookkeeping; the rest is the specification itself.

| Phase | Scope | Status |
| --- | --- | --- |
| 1 | Monorepo, design system, app shell, Clerk, database, workspaces, roles, legal pages, Coming soon pages, deployment to Cloudflare and Northflank | **Built** (not deployed; sign-in not yet tested with real Clerk keys) |
| 2 | Composer, media relay, validation, previews, text drafts | Not started |
| 3 | OAuth and publishing for Facebook Pages and Instagram, progress, history, retry | Not started |
| 4 | Threads and LinkedIn profiles | Not started |
| 5 | Polar billing and limits | Not started |
| 6 | YouTube, then TikTok, Pinterest, X, one at a time | Not started |
| Later | Do **not** build: scheduling, calendar, media library, analytics, AI captions, bulk tools, public API | Out of scope |

---

## CORE PRODUCT DECISION: KINSOPA IS A BRIDGE

We do not store users' media. Files pass through our server to the platforms and are
deleted. There is no media library and no scheduling at launch.

## NON-NEGOTIABLE RULES

1. Never fake publishing, connections, payments or data.
2. A platform without credentials or approval shows "Not available yet" with the reason.
3. Every control works, except those explicitly labelled "Coming soon".
4. Official OAuth only. Never ask for social account passwords.
5. No secrets or social tokens in frontend code, API responses, URLs or logs.
6. Nothing publishes without an explicit click.
7. Never add watermarks or promotional text to user content.

## STACK

Monorepo, TypeScript throughout.

- `/web`: React + Vite + Tailwind + TanStack Query, deployed to Cloudflare Workers static
  assets at kinsopa.com.
- `/api`: Node + Fastify in Docker, deployed to Northflank at api.kinsopa.com.
- `/shared`: zod schemas, platform capability rules, types.
- Database: PostgreSQL (Northflank addon) with Drizzle and migrations.
- Jobs: Postgres-backed queue (pg-boss). No Redis. API and worker run in ONE service
  instance at launch; keep them separable.
- Auth: Clerk. Payments: Polar.

Provide Dockerfile, `.env.example`, health check, CI-friendly scripts and a step-by-step
`DEPLOY.md` for Cloudflare, Northflank, Clerk, Polar and DNS.

## AUTH (CLERK)

Clerk handles sign up, sign in, password reset and sessions. The API verifies the Clerk
session token on every request. Sync users through signature-verified Clerk webhooks, and
also create the user on first authenticated request. Workspaces, memberships and roles
(Owner, Admin, Editor, Viewer) live in our database. Every query is scoped by
`workspace_id` and checked server-side.

## MEDIA RELAY

1. Browser uploads directly to the API in resumable chunks of 50MB or less, with progress
   and retry.
2. The server writes to temporary local disk, checks real file type, size, dimensions and
   duration.
3. Platforms that accept bytes receive a stream. Platforms that need a URL receive a
   signed, unguessable, expiring HTTPS URL on api.kinsopa.com (or a verified media
   subdomain).
4. Delete the file as soon as every target has finished. Hard expiry after 2 hours. A
   cleanup job and startup sweep remove orphans.
5. If a file is gone (expiry or restart), mark the target failed and ask the user to
   re-upload. Never publish a partial file.

Configurable `MAX_UPLOAD_MB` (default 250), per-user concurrency limit and a free-disk
check that rejects uploads cleanly.

Convert images to JPEG only where a platform requires it, and show that in the preview.
No video transcoding: validate and explain.

Store only text, metadata, per-platform status and live post links.

## DESIGN

A calm, premium creative studio. The user's content is the most colourful thing on screen.

Colours: brandGreen `#2EBD7A`, brandPink `#F25C9A`, deepGreen `#0F6B4A` (primary buttons,
white text), deepPink `#B82567` (pink text), ink `#17211D`, muted `#66706B`, canvas
`#FAFAF8`, surface `#FFFFFF`, line `#E7E8E3`.

Brand gradient: green at BOTTOM, pink at TOP:
`linear-gradient(to top, #2EBD7A, #F5C3A8, #F25C9A)`.
Use only on logo, onboarding, marketing hero and a 3px "gradient thread" marking the
selected nav item, active platform tab and publishing progress. No blue or purple theme,
no glassmorphism, no decorative clutter.

Type: Plus Jakarta Sans headings, Inter interface. 8px control radius, 12px cards, 1px
borders, shadows only on overlays. Lucide icons; official platform marks per brand rules.

Desktop first, fully usable at 360px. WCAG AA, keyboard access, visible focus. Status
always uses icon plus text.

## NAVIGATION

Sidebar: workspace switcher, Create button, Home, Posts, Calendar [Coming soon], Analytics
[Coming soon], Connections; bottom: usage, Settings, account, Feedback.

Mobile bottom bar: Home, Posts, Create, Connections, More.

## PAGES

Public: landing, pricing, sign in, sign up, privacy, terms, data deletion.

Onboarding (skippable, resumable): name workspace; connect accounts, showing each
platform's requirements and permissions; create first post.

Home: failures and expired connections first, then recent publishes, drafts, account
health, one clear Create action.

Posts: tabs All, Published, Failed, Drafts. Search and platform filter. Each post shows
per-account status, live link, error, retry, and "Use again" (copies text; media must be
re-uploaded).

Connections: "X of Y accounts", several accounts per platform, account groups; status
Connected, Expiring, Reconnect needed, Permission missing; reconnect and disconnect
(revoke and delete tokens).

Calendar and Analytics: one simple "Coming soon" page each, with no sample data.

Settings: profile, workspace, members, billing, usage, delete account and data.

Every screen has loading, empty, error and success states.

## COMPOSER (most important screen)

Account chips and saved groups on top, editor left, live approximate preview right, sticky
footer: Save draft, Schedule (disabled, "Coming soon"), Publish now. On mobile, Edit and
Preview are tabs.

Supports text, image, video and multi-image/carousel. Format follows content.

Tabs: Original plus one per account. A version follows Original until a field is edited,
then shows "Customised" and "Reset to original".

Per version: caption, hashtags, link, media choice and order, alt text, platform options.

Live checks for characters, hashtags, file type, size, duration and aspect, from one shared
capability config that the server also enforces. An invalid account says how to fix it or
can be removed.

Drafts autosave text and settings only; say clearly that media is not saved.

Publish now shows a confirmation listing accounts, then a live progress screen with each
account's status. Publishing continues if the tab closes after upload completes. Warn
before closing during upload.

## PUBLISHING ENGINE

One adapter per platform: capabilities, validate, publish, getStatus, refreshToken.

Variant statuses: draft, queued, publishing, processing, published, failed, needs_review.
Post status is derived, including `partially_published`.

Each account is its own job with a unique idempotency key. Disable double submit. One
failure never blocks the others.

Save provider container/upload IDs so async processing can resume after restart.

Retry only clearly temporary errors, max 3, with backoff. If the outcome is unknown
(timeout after sending), check the platform, mark `needs_review` and NEVER auto-retry.
Manual retry targets failed accounts only.

## PLATFORMS

Feature flag for each; off until configured.

- **Facebook**: Pages only; `pages_manage_posts`, `pages_show_list`,
  `pages_read_engagement`.
- **Instagram**: professional accounts only; container then publish; 100 posts per 24h;
  JPEG images; no text-only posts.
- **Threads**: `threads_basic`, `threads_content_publish`; 500 characters; carousel 2–20;
  250 posts per 24h.
- **LinkedIn**: personal profiles with `w_member_social`; Pages only after Community
  Management API approval; tokens expire in 60 days, so prompt reconnect.
- **YouTube**: video only; set visibility and made-for-kids explicitly; track the shared
  daily upload quota.
- **TikTok**: Content Posting API. Unaudited apps post privately only; label this. Posting
  screen must fetch creator info, show nickname, check max duration, have editable title,
  privacy dropdown with no default, comment/duet/stitch unchecked, commercial disclosure
  off by default, preview, and the text "By posting, you agree to TikTok's Music Usage
  Confirmation". Follow TikTok's current content sharing guidelines in full. Photo posts
  need a URL on our verified domain.
- **X**: paid per post and more for links; keep the flag off until metering and per-plan
  allowances work.
- **Pinterest**: image or video plus board; Trial access Pins are visible only to their
  creator.

Do not offer editing or deleting live posts unless the adapter really supports it.

## SECURITY

Encrypt social tokens with AES-256-GCM using `TOKEN_ENCRYPTION_KEY`. OAuth state is
single-use and expiring; use PKCE where supported; callbacks on api.kinsopa.com. Restrict
CORS to our domains. Rate-limit uploads and publishing. Verify all webhook signatures.
Sanitise logs. Protect any URL fetching against SSRF. Implement provider data-deletion
callbacks.

## DATA MODEL

`users(clerk_id)`, `workspaces`, `memberships`, `invitations`, `social_accounts`,
`social_credentials`, `oauth_states`, `account_groups`, `posts`, `post_variants`,
`temp_uploads(path, size, mime, expires_at, deleted_at)`, `publish_jobs`, `publish_attempts`,
`plans`, `subscriptions`, `usage_records(unique source_id)`, `webhook_events(unique
provider event id)`, `audit_logs`.

## PAYMENTS (POLAR)

Use Polar hosted checkout and customer portal, sandbox first. Link the Polar customer to
the workspace. Grant or change access only from signature-verified, idempotent webhooks.
Handle renewal, cancel, past due, refund and downgrade.

Plans are database records, limits enforced server-side:

| Plan | Price | Workspaces | Users | Accounts | Publishes |
| --- | --- | --- | --- | --- | --- |
| Free | $0 | 1 | 1 | 3 | 10 / month |
| Creator | $12 | 1 | 1 | 10 | unlimited under fair use |
| Studio | $29 | 3 | 3 | 25 | unlimited under fair use |
| Agency | $79 | 10 | 10 | 75 | unlimited under fair use |

One publish = one post, however many accounts receive it. Yearly costs 10 months. Do not
advertise scheduling, analytics or AI as included.

## PHASES

1. Monorepo, design system, app shell, Clerk, database, workspaces, roles, legal pages,
   Coming soon pages, deployment to Cloudflare and Northflank.
2. Composer, media relay, validation, previews, text drafts.
3. OAuth and publishing for Facebook Pages and Instagram, progress, history, retry.
4. Threads and LinkedIn profiles.
5. Polar billing and limits.
6. YouTube, then TikTok, Pinterest, X, one at a time.
7. Later, do not build: scheduling, calendar, media library, analytics, AI captions, bulk
   tools, public API.

## ACCEPTANCE TESTS

- Workspace A cannot read or change workspace B through any endpoint.
- No token or secret reaches the browser or logs.
- Temporary files are gone after publishing, failure or expiry.
- Double-clicking Publish posts once.
- One failed account does not stop the others.
- Unknown outcomes are never auto-retried.
- An unconfigured platform cannot be published to.
- Customised fields survive edits to Original.
