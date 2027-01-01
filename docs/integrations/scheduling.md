# Scheduling — full integration guide

Scheduling is **built** for a single future time: the composer has a Schedule toggle with a
date, time and IANA time zone, the API stores `scheduledAt` on the post and each job, and the
worker claims a job only when `next_run_at` is due. What is still missing is the calendar view
and repeating posts — the phases below describe the full design.

This file is the complete build plan: schema, API, worker, UI, time zones, edge cases and
tests. Follow it in order; each phase is shippable on its own.

---

## 0. What scheduling means here

A user picks a date and time for a post. At that moment the app runs the same publish flow
it runs for "Publish now" — same adapters, same validation, same jobs. Scheduling adds a
**time**, not a second publishing path.

Consequences that drive the design:

- The media has to exist at publish time. Because we do not store media, a scheduled post
  must either (a) upload media when scheduled and keep the file until it publishes, or
  (b) publish text-only when scheduled and require the user to add media at publish time.
  Choose (a) with a bounded retention (see §7) — it is the only option users will accept.
- A scheduled post can become invalid (token expired, platform limit reached, plan lapsed).
  It must fail visibly, never silently.
- Time zones are the user's, not the server's.

## 1. Phase 1 — schema

Migration (`api/src/db/schema.ts` + a Drizzle migration):

```ts
// posts
scheduledFor: timestamp('scheduled_for', { withTimezone: true }),   // null = not scheduled
scheduleTimezone: text('schedule_timezone').notNull().default('UTC'),
// publish_jobs
runAt: timestamp('run_at', { withTimezone: true }),                  // when the worker may run it
```

Add to `postStatusEnum`: nothing — reuse `queued` for "scheduled and waiting". Add a
separate boolean if you prefer an explicit tab:

```ts
scheduled: boolean('scheduled').notNull().default(false)
```

Recommended: keep `status` untouched and treat `scheduled_for IS NOT NULL AND status =
'queued'` as "scheduled". Fewer states, no migration of existing rows.

Indexes:

```sql
CREATE INDEX posts_workspace_scheduled_idx ON posts (workspace_id, scheduled_for)
  WHERE scheduled_for IS NOT NULL;
CREATE INDEX publish_jobs_run_at_idx ON publish_jobs (status, run_at);
```

`publish_jobs.next_run_at` already exists for retry backoff; `run_at` is the scheduled time
and stays untouched by retries, so the Calendar can always show the original intent.

## 2. Phase 2 — API

```
POST   /v1/workspaces/:workspaceId/posts/:postId/schedule   { scheduledFor, timezone }
PATCH  /v1/workspaces/:workspaceId/posts/:postId/schedule   { scheduledFor, timezone }
DELETE /v1/workspaces/:workspaceId/posts/:postId/schedule   // back to draft
GET    /v1/workspaces/:workspaceId/schedule?from&to         // calendar range
```

Rules for `schedule`:

1. `scheduledFor` must be at least **5 minutes** in the future and at most **1 year** ahead.
2. `timezone` must be a valid IANA name (`Intl.supportedValuesOf('timeZone')` or try/catch
   `Intl.DateTimeFormat`). Store it; do not convert the user's intent away.
3. Validate every selected variant with `validateVariantContent` — a scheduled post must be
   valid *now*, not maybe-valid later.
4. Refuse when the workspace has no connected account for a selected variant, when the
   account is `reconnect_needed`, or when the platform is not `live`.
5. Refuse when the account limit or plan no longer allows the selection.
6. Persist `scheduled_for` (UTC), `schedule_timezone`, set variants to `queued`, create one
   `publish_jobs` row per variant with `run_at = scheduled_for` and
   `idempotency_key = '${postId}:${variantId}:sched:${scheduledForEpoch}'`, and enqueue a
   delayed pg-boss job (`sendAfter(runAt - now)`).
7. `DELETE` cancels: set variants back to `draft`, job status `cancelled`, remove the queued
   job (`boss.cancel(id)` — store the job id in `publish_jobs.metadata` or a new column).

Editing a scheduled post's content must not change its time; rescheduling must cancel the old
delayed job before creating the new one, otherwise it publishes twice.

## 3. Phase 3 — worker and the moment of publishing

pg-boss `sendAfter` handles the delay, but **the database is the source of truth**. A missed
or early job must self-correct:

```ts
await boss.work('publish.scheduled', async () => {
  // Claim due jobs: status='queued' AND run_at <= now() ORDER BY run_at LIMIT 50
  // FOR UPDATE SKIP LOCKED, then hand each to the normal publish flow.
});
```

- Run the sweep **every minute** as a safety net, in addition to `sendAfter`. Restarts,
  redeploys and clock drift are normal; the sweep makes them harmless.
- Re-check at publish time, in this order: subscription active → account still connected →
  variant still valid → platform daily limit → then publish.
- Any failure marks the variant `failed` with a user-safe reason and the post
  `partially_published` / `failed`. Home shows it under failures.
- Never auto-retry an unknown outcome (same rule as immediate publishing).
- If the worker was down for an hour, due jobs run as soon as it returns — do not skip them.
  If they are older than 24 hours, mark `needs_review` instead of posting stale content.

## 4. Phase 4 — calendar UI

Replace the coming-soon Calendar page (`web/src/pages/app/` — add `CalendarPage.tsx`) and
enable the sidebar item.

- Month grid + a day list on mobile. Each cell shows chips: platform icon, time, status.
- Clicking a chip opens the post; dragging moves it (call `PATCH …/schedule` with the new
  time; optimistic update, roll back on error).
- "New post" on a day opens the composer with that date pre-filled.
- Empty state: "Nothing scheduled yet. Pick a day to plan your week."
- Show the user's time zone under the calendar header with a picker
  (`Intl.DateTimeFormat().resolvedOptions().timeZone` as the default).
- Use the same `PlatformIcon`/`PlatformMark` components as everywhere else, and only
  `PLATFORM_DISPLAY_ORDER` (X stays hidden).

Composer changes (`ComposePage.tsx`):

- Enable the footer's Schedule button; open a small dialog: date, time, time zone, and a
  summary line ("Goes out Tue 6 Jan, 09:00 · 4 accounts").
- After scheduling, show the post in Posts with a Scheduled tab (add `scheduled` to the
  existing tabs: All, Published, Failed, Drafts, Scheduled).
- Draft autosave keeps working; scheduling is an explicit action with its own confirmation.

## 5. Time zones and DST

- Store UTC in `scheduled_for`; keep the IANA zone the user chose in `schedule_timezone`.
- "9am every Tuesday" style repeats are out of scope — a schedule is one instant.
- A time that does not exist because of a spring-forward gap: refuse at input time with
  "That time does not exist in this time zone on that date."
- A time that happens twice in autumn: pick the first occurrence and say so in the
  confirmation.
- Render every time in the workspace's chosen zone, with the zone name beside it.

## 6. Limits and plan gating

- Scheduling is a paid feature: check `subscriptions.status = 'active'` at schedule time
  **and** at publish time. A lapsed subscription cancels scheduled posts (set `draft`, tell
  the user) — it never publishes and never deletes.
- Optional per-plan cap on scheduled posts in the next 30 days; enforce in `limits.ts`.
- Platform daily limits (`postsPer24h`) are evaluated when the post is *queued* and again at
  publish time. A scheduled burst that would exceed a platform limit is refused at queue
  time with the next free slot suggested.

## 7. Media retention for scheduled posts

This is the one place the "delete immediately" rule bends, so make it explicit:

- On scheduling, keep the uploaded file with `temp_uploads.expires_at = scheduled_for + 2h`
  (maximum 30 days).
- The cleanup job deletes expired files; if a file is missing at publish time the variant
  fails with "The media for this post expired. Upload it again and reschedule."
- Show the retention window in the schedule dialog: "Media is kept until this post publishes,
  then deleted."
- Never keep the file after the post publishes, fails or is cancelled.

## 8. Notifications (optional, after the core ships)

- Email the author when a scheduled post fails.
- Do not add reminders, digests or a notification centre unless asked.

## 9. Tests

- Scheduling in the past or more than a year ahead is refused.
- A schedule created in `Asia/Karachi` publishes at the same UTC instant.
- Restarting the API does not lose a due job (the sweep picks it up).
- Two workers running at once publish a scheduled post exactly once.
- Editing content keeps the time; rescheduling cancels the old job and publishes once.
- Cancelling removes the job and returns the post to Drafts.
- A lapsed subscription cancels instead of publishing.
- A missing media file fails the variant with the re-upload message.
- A platform daily limit reached at publish time marks the variant failed, not retried forever.

## 10. Order of work

1. Schema + migration + `scheduledFor` on the post DTO.
2. `schedule` / `cancel` routes + validation.
3. Worker sweep + `sendAfter` + publish-time re-checks.
4. Composer dialog and Scheduled tab.
5. Calendar page.
6. Retention changes and failure emails.
7. Flip the marketing copy from "coming soon" (`Faq.tsx`, `Scheduling.tsx`,
   `TermsPage.tsx`, `ProductMenu.tsx`) and the disabled composer button.
