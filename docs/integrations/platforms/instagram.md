# Instagram (Business or Creator, Instagram Login)

Publishes to an Instagram **Business or Creator** account through **Business Login for
Instagram** — Meta's *Instagram API with Instagram Login*. The account needs **no Facebook
Page**, and the user never signs in with Facebook for this integration. Facebook Pages are a
separate integration (`facebook.md`). Capability config: `PLATFORM_CAPABILITIES.instagram`.

> Instagram changes its publishing API and review rules regularly. Verify endpoints and
> limits against Meta's current docs before shipping.

---

## 1. What you need before starting

- An Instagram **professional** account — Business or Creator. Personal accounts cannot
  authorize the API at all.
- **No Facebook Page.** Instagram Login does not read Pages, and a Creator account without
  one connects and publishes normally.
- A Meta developer app with the **Instagram** product added and **Business login settings**
  configured (Instagram App ID + Instagram App Secret). This is a different ID pair from the
  Facebook app ID used by `facebook.md`, which is why they live in separate env variables.
- Business Verification and App Review for `instagram_business_basic` and
  `instagram_business_content_publish` before accounts you do not own can connect.
- A public HTTPS URL for every image/video you publish (see `media-relay.md`).

## 2. Why Instagram Login, not Facebook Login

| | **Instagram API with Instagram Login** (this repo) | Instagram API with Facebook Login |
| --- | --- | --- |
| Login | Instagram ("Business Login for Instagram") | Facebook |
| Facebook Page | **Not required** | Required, with the IG account linked to it |
| Token | Instagram user token, 60 days, refreshable | Facebook Page token, no expiry |
| Host | `graph.instagram.com` (code exchange on `api.instagram.com`) | `graph.facebook.com` |
| Scopes | `instagram_business_basic`, `instagram_business_content_publish` | `instagram_basic`, `instagram_content_publish`, `pages_show_list`, … |
| Account id used to publish | Instagram-scoped user id (`user_id`) | IG id behind the Page |

Facebook keeps the Facebook-Login path; Instagram no longer touches it.

## 3. Create the developer app

1. developers.facebook.com → **Create app** → type **Business**.
2. Add the **Instagram** product, then open **API setup with Instagram login**.
3. **3. Set up Instagram business login → Business login settings**:
   - Copy **Instagram App ID** → `INSTAGRAM_APP_ID`
   - Copy **Instagram App Secret** → `INSTAGRAM_APP_SECRET`
   - **OAuth redirect URIs**: `https://api.kinsopa.com/v1/oauth/instagram/callback`
     (plus `http://localhost:8787/v1/oauth/instagram/callback` for local work). It must
     match `callbackUrl('instagram')` exactly, including the trailing path.
4. **Permissions**: `instagram_business_basic`, `instagram_business_content_publish`.
   Submit both for App Review with a screen recording of connect + publish.
5. Add test accounts under **App roles** while the app is in Development mode.

## 4. OAuth flow (what the code does)

Files: `api/src/services/oauth.ts` (`startConnection`, `runComplete`,
`exchangeInstagramCode`, `fetchInstagramProfile`), `api/src/routes/oauth.ts`.

**a. Start** — `POST /v1/workspaces/:workspaceId/connections/instagram/start` creates the
single-use `oauth_states` row and returns:

```
https://www.instagram.com/oauth/authorize
  ?client_id=<INSTAGRAM_APP_ID>
  &redirect_uri=<API_PUBLIC_URL>/v1/oauth/instagram/callback
  &response_type=code
  &scope=instagram_business_basic,instagram_business_content_publish
  &enable_fb_login=false        ← hides the Facebook option
  &state=<single-use state>
```

**b. Callback** — the browser returns to
`GET /v1/oauth/instagram/callback?code&state`. A cancelled flow arrives as
`?error=access_denied`, which maps to the `denied` reason. The code is valid for 1 hour and
once only.

**c. Exchange the code** (a `POST` with the fields in the body, as Meta documents it
with `curl -F` — never in the query string):

```
POST https://api.instagram.com/oauth/access_token
  client_id=<INSTAGRAM_APP_ID>
  client_secret=<INSTAGRAM_APP_SECRET>
  grant_type=authorization_code
  redirect_uri=<same redirect URI as above>
  code=<code>
→ { "data": [ { "access_token": "…", "user_id": "<IG_ID>", "permissions": "instagram_business_basic,…" } ] }
```

The returned token is short-lived (about an hour). Exchange it for the 60-day one:

```
GET https://graph.instagram.com/access_token
  ?grant_type=ig_exchange_token
  &client_secret=<INSTAGRAM_APP_SECRET>
  &access_token=<short-lived token>
→ { "access_token": "…", "token_type": "bearer", "expires_in": 5183944 }
```

**d. Identify the account:**

```
GET https://graph.instagram.com/v23.0/me
  ?fields=user_id,username,account_type,profile_picture_url
  &access_token=<long-lived token>
→ { "user_id": "<IG_ID>", "username": "…", "account_type": "Business|Media_Creator", … }
```

`user_id` is the **Instagram-scoped user id** the publishing endpoints take; `id` is only
app-scoped and is used as a fallback. `account_type` of `Personal` (or anything that is not
`Business` / `Media_Creator`) ends the flow with `no_accounts` — such an account cannot
publish, so it is never stored.

**e. Store it.** `social_accounts`: `external_id = user_id`, `display_name = @username`,
`avatar_url = profile_picture_url`, `scopes` from the granted `permissions`,
`token_expires_at = now + expires_in`, `metadata = { igUserId, loginType: 'instagram',
accountType }`. `social_credentials` holds the sealed bundle with the long-lived token, its
`expiresAt`, and `extra.igUserId` / `extra.loginType`.

**f. Redirect** to `WEB_ORIGIN + redirect_to` with `?connected=instagram`, or
`?connect=failed&platform=instagram&reason=<denied|expired|no_accounts|not_configured|provider_error>`.
No token, code or provider body ever reaches the URL or the logs.

## 5. Tokens and refresh

- The stored token lasts **60 days**. `social_accounts.token_expires_at` mirrors it, so the
  UI can show "Expiring" without decrypting anything.
- `refreshInstagramToken(accountId)` in `api/src/services/oauth.ts` calls
  `GET https://graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token&access_token=…`
  and stores the new token with a fresh 60-day expiry. Meta only refreshes tokens that are at
  least 24 hours old and not yet expired, so a monthly job (or a check before each publish)
  keeps accounts alive indefinitely.
- A refused refresh marks the account `reconnect_needed` and returns `null`: the user has to
  sign in to Instagram again. Never retry a refused token in a loop.
- Accounts connected **before** this change used a Facebook Page token
  (`extra.pageId`, no `loginType`). They keep working until the user disconnects, and
  `refreshInstagramToken` returns `null` for them — they cannot be refreshed. Ask those
  users to reconnect, which moves them onto Instagram Login.

## 6. Publishing — container, then publish

Instagram never accepts bytes directly. It fetches from a public URL, and every call uses
the Instagram user token against `graph.instagram.com` with the IG_ID from `user_id`.

**Single image**

```
POST https://graph.instagram.com/v23.0/{IG_ID}/media
  image_url=https://api.kinsopa.com/v1/media/<id>?exp=…&sig=…
  caption=<body + hashtags>
→ { id: "<creation-id>" }
```

**Carousel (2–20)**

```
# one container per item
POST /{IG_ID}/media  { image_url, is_carousel_item: true }   → id ×N
# the carousel container
POST /{IG_ID}/media  { media_type: "CAROUSEL", children: "<id,id,…>", caption }
→ { id }
```

**Reel / video**

```
POST /{IG_ID}/media
  media_type=REELS
  video_url=<signed URL>
  caption=…
  share_to_feed=true
→ { id }
```

**Wait for the container** — poll until it is finished or errors:

```
GET /{creation-id}?fields=status_code,status
→ status_code: EXPIRED | ERROR | FINISHED | IN_PROGRESS | PUBLISHED
```

Poll every 5 seconds, give up after ~5 minutes (`processing` → `failed` with a clear message).

**Publish**

```
POST /{IG_ID}/media_publish  { creation_id }
→ { id: "<media-id>" }
```

**Live link** — the media id is not a URL:

```
GET /{media-id}?fields=permalink
```

Store the permalink as `remote_url`. This is the reason `getStatus()`/post-publish lookup
matters for Instagram: without it the Posts screen has no link.

**Rate limit** — `GET /{IG_ID}/content_publishing_limit` reports usage; 100 API-published
posts per rolling 24 hours per account, carousels counting as one. Enforce it before
queueing.

Error mapping: `9007` / `2207026` (media not ready) → keep polling; `36003` (aspect ratio) →
permanent failure with the aspect hint; `4` / `17` (rate limit) → retryable; `190` → token
(refresh, then `reconnect_needed`).

## 7. Media and limits

- **JPEG only.** Convert PNG/WebP with `sharp` before upload and say so in the preview
  (`requiresJpeg: true` in the config).
- Images up to 8MB, aspect ratio between 4:5 and 1.91:1.
- Video: MP4/MOV, 3 seconds to 15 minutes, up to 100MB (Reels).
- **No text-only posts** — at least one image or video is mandatory.
- 2,200 characters, 30 hashtags, links are not clickable (the composer already says so).
- Shopping tags and filters are not available through the API.

## 8. Kinsopa env

```
INSTAGRAM_APP_ID=…      # Instagram App ID  (App Dashboard → Instagram → API setup with Instagram login)
INSTAGRAM_APP_SECRET=…  # Instagram App Secret
```

These are the Instagram Login credentials, not the Facebook app's. Flip `live: true` in the
capability config only after App Review.

## 9. Adapter checklist

- [ ] `validate()` — media required, JPEG, aspect, 2–20 carousel items, caption length
- [ ] `publish()` — create container(s), persist `remote_container_id`, poll, publish
- [ ] `getStatus()` — resume polling after a restart using the container id
- [ ] `remote_url` from `permalink`
- [ ] `refreshToken()` — `refreshInstagramToken` (see §5)
- [ ] `revoke()` — `DELETE /me/permissions` with the Instagram user token
- [ ] daily limit check (100/24h, via `content_publishing_limit`)
- [ ] Instagram data-deletion webhook (shared with Facebook)

## 10. How to test

1. Use a **Creator** account with no Facebook Page — that is the case this integration
   exists for — plus a Business account, in Development mode with the account added to the
   app's roles.
2. Connect: the browser must land on instagram.com (never facebook.com), and the account
   must appear with its `@username` and an expiry 60 days out.
3. Disconnect, connect a **personal** account: it must fail with "No Instagram account was
   found that Kinsopa can post to." and store nothing.
4. Publish: single image, 3-image carousel, a Reel, and a post with a PNG (confirm it is
   converted to JPEG and the preview said so).
5. Try a text-only post — the composer must block it before any API call.
6. Try a 21-image carousel — blocked with the exact limit.
7. Kill the API mid-poll and restart: `getStatus()` must finish the publish without
   double-posting.
8. Call `refreshInstagramToken` on a stored account and confirm the expiry moves forward and
   the account stays `connected`.
