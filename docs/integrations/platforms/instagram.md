# Instagram (professional accounts)

Publishes to an Instagram **Business or Creator** account. No personal accounts, no text-only
posts. Capability config: `PLATFORM_CAPABILITIES.instagram`.

> Instagram changes its publishing API and review rules regularly. Verify endpoints and
> limits against Meta's current docs before shipping.

---

## 1. What you need before starting

- An Instagram **professional** account (Business or Creator) — switch it in the app:
  Settings → Account type.
- A **Facebook Page** linked to that Instagram account (Instagram app → Edit profile → Page).
  Required by the Facebook-Login path used by this config.
- A Meta developer app with **Instagram Graph API** access, plus Business Verification and
  App Review (same app as Facebook is fine).
- A public HTTPS URL for every image/video you publish (see `media-relay.md`).

## 2. Two possible auth paths — pick one

| Path | Login | Account model | Notes |
| --- | --- | --- | --- |
| **A. Instagram Graph API via Facebook Login** | Facebook | IG professional account linked to a Page | Matches the current config (`instagram_basic`, `instagram_content_publish`, `pages_show_list`) |
| **B. Instagram API with Instagram Login** | Instagram | IG professional account, no Page needed | Simpler onboarding; different token host (`api.instagram.com`) and scopes (`instagram_business_basic`, `instagram_business_content_publish`) |

This repo is set up for **A**. If you switch to B, change the scopes in the capability config
and the token endpoint in the adapter — the publish endpoints are the same shape.

## 3. Create the developer app (path A)

1. developers.facebook.com → Create app → type **Business**.
2. Add products: **Facebook Login for Business** and **Instagram Graph API**.
3. App settings → Basic: copy App ID/secret into `INSTAGRAM_APP_ID` / `INSTAGRAM_APP_SECRET`
   (or reuse the Facebook values; both are read separately so either works).
4. Facebook Login → Settings → Valid OAuth Redirect URIs:
   `https://api.kinsopa.com/v1/oauth/instagram/callback` (+ the localhost equivalent).
5. App Review → request `instagram_basic`, `instagram_content_publish`,
   `pages_show_list`, `pages_read_engagement`, plus `business_management` if you list
   businesses. Provide the same screen recording as for Facebook.

## 4. OAuth and finding the Instagram account

Use the Facebook Login dialog with
`scope=instagram_basic,instagram_content_publish,pages_show_list,pages_read_engagement`,
exchange the code exactly as in `facebook.md`, then resolve the IG account:

```
GET https://graph.facebook.com/v23.0/me/accounts?fields=id,name,instagram_business_account{id,username,profile_picture_url}
```

`instagram_business_account.id` is the **IG user id** — store it as `social_accounts.external_id`,
`username` as `display_name`, `profile_picture_url` as `avatar_url`. Store the Page token (it
authorizes both the Page and the IG account) in the encrypted bundle, with
`extra.igUserId` and `extra.pageId`.

If a Page has no `instagram_business_account`, that account is not eligible — show the
requirement text from the capability config instead of an error.

## 5. Publishing — container, then publish

Instagram never accepts bytes directly. It fetches from a public URL.

**Single image**

```
POST https://graph.facebook.com/v23.0/{ig-user-id}/media
  image_url=https://api.kinsopa.com/v1/media/<id>?exp=…&sig=…
  caption=<body + hashtags>
→ { id: "<creation-id>" }
```

**Carousel (2–10)**

```
# one container per item
POST /{ig-user-id}/media  { image_url, is_carousel_item: true }   → id ×N
# the carousel container
POST /{ig-user-id}/media  { media_type: "CAROUSEL", children: "<id,id,…>", caption }
→ { id }
```

**Reel / video**

```
POST /{ig-user-id}/media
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
POST /{ig-user-id}/media_publish  { creation_id }
→ { id: "<media-id>" }
```

**Live link** — the media id is not a URL:

```
GET /{media-id}?fields=permalink
```

Store the permalink as `remote_url`. This is the reason `getStatus()`/post-publish lookup
matters for Instagram: without it the Posts screen has no link.

Error mapping: `9007` / `2207026` (media not ready) → keep polling; `36003` (aspect ratio) →
permanent failure with the aspect hint; `4` / `17` (rate limit) → retryable; `190` → token.

## 6. Media and limits

- **JPEG only.** Convert PNG/WebP with `sharp` before upload and say so in the preview
  (`requiresJpeg: true` in the config).
- Images up to 8MB, aspect ratio between 4:5 and 1.91:1.
- Video: MP4/MOV, 3 seconds to 15 minutes, up to 100MB (Reels).
- **No text-only posts** — at least one image or video is mandatory.
- 2,200 characters, 30 hashtags, links are not clickable (the composer already says so).
- **100 API-published posts per rolling 24 hours** per account — enforce before queueing.

## 7. Kinsopa env

```
INSTAGRAM_APP_ID=…
INSTAGRAM_APP_SECRET=…
```

Flip `live: true` in the capability config only after App Review.

## 8. Adapter checklist

- [ ] `validate()` — media required, JPEG, aspect, 2–10 carousel items, caption length
- [ ] `publish()` — create container(s), persist `remote_container_id`, poll, publish
- [ ] `getStatus()` — resume polling after a restart using the container id
- [ ] `remote_url` from `permalink`
- [ ] `refreshToken()` — re-exchange the long-lived user token
- [ ] `revoke()` — `DELETE /me/permissions`
- [ ] daily limit check (100/24h)
- [ ] Instagram data-deletion webhook (shared with Facebook)

## 9. How to test

1. Use a Business account linked to a test Page; in Development mode only app roles work.
2. Publish: single image, 3-image carousel, a Reel, and a post with a PNG (confirm it is
   converted to JPEG and the preview said so).
3. Try a text-only post — the composer must block it before any API call.
4. Try an 11-image carousel — blocked with the exact limit.
5. Kill the API mid-poll and restart: `getStatus()` must finish the publish without
   double-posting.
