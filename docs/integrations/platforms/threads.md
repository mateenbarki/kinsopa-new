# Threads

Posts text, images, video and carousels to a Threads account. Capability config:
`PLATFORM_CAPABILITIES.threads`.

> Verify endpoints, scopes and limits against Meta's Threads API documentation before
> shipping.

---

## 1. What you need before starting

- A Threads account (it is created from an Instagram account).
- A Meta developer app (the same one as Facebook/Instagram is fine) with the **Threads API**
  product added.
- A public HTTPS URL for images and video (see `media-relay.md`).
- App Review for `threads_content_publish`.

## 2. Create the app

1. developers.facebook.com → your app → **Add product → Threads API**.
2. Copy the Threads **App ID** and **App secret** into `THREADS_APP_ID` /
   `THREADS_APP_SECRET` (Threads can share the Meta app id/secret; they are separate env keys
   so you can also use a dedicated app).
3. Threads API → Settings → **Redirect callback URLs**:
   `https://api.kinsopa.com/v1/oauth/threads/callback` (+ localhost for dev).
4. Request scopes: `threads_basic`, `threads_content_publish`. Optionally
   `threads_read_replies`, `threads_manage_insights` (not needed for publishing).

## 3. OAuth

```
GET https://threads.net/oauth/authorize
  ?client_id=<APP_ID>
  &redirect_uri=https://api.kinsopa.com/v1/oauth/threads/callback
  &scope=threads_basic,threads_content_publish
  &response_type=code
  &state=<single-use state>
```

Exchange (form-encoded):

```
POST https://graph.threads.net/oauth/access_token
  client_id, client_secret, grant_type=authorization_code, redirect_uri, code
→ { access_token, user_id }
```

That token is short-lived. Exchange for a long-lived token (60 days):

```
GET https://graph.threads.net/access_token
  ?grant_type=th_exchange_token&client_secret=<APP_SECRET>&access_token=<short-lived>
```

Refresh before expiry (no client secret needed):

```
GET https://graph.threads.net/refresh_access_token
  ?grant_type=th_refresh_token&access_token=<long-lived>
→ { access_token, expires_in }
```

Set `token_expires_at = now + expires_in` and refresh when under 7 days remain — otherwise the
account silently dies. `user_id` is `social_accounts.external_id`; fetch the profile for the
display name and avatar:

```
GET https://graph.threads.net/v1.0/{user-id}?fields=id,username,name,threads_profile_picture_url
```

## 4. Publishing — two steps, like Instagram

**Text**

```
POST https://graph.threads.net/v1.0/{user-id}/threads
  media_type=TEXT
  text=<body + hashtags>
→ { id: "<creation-id>" }
```

**Image**

```
POST …/threads
  media_type=IMAGE
  image_url=<signed URL>
  text=…
```

**Video**

```
POST …/threads
  media_type=VIDEO
  video_url=<signed URL>
  text=…
```

**Carousel (2–20 items)**

```
# per item
POST …/threads  { media_type: "IMAGE"|"VIDEO", image_url|video_url, is_carousel_item: true }
# the carousel
POST …/threads  { media_type: "CAROUSEL", children: "<id,id,…>", text }
```

Then poll the container:

```
GET https://graph.threads.net/v1.0/{creation-id}?fields=status,error_message
→ status: IN_PROGRESS | FINISHED | ERROR | EXPIRED | PUBLISHED
```

Publish:

```
POST https://graph.threads.net/v1.0/{user-id}/threads_publish
  creation_id=<creation-id>
→ { id: "<threads-media-id>" }
```

Live link: `https://www.threads.net/@{username}/post/{threads-media-id}` — build it from the
stored username and the returned media id and save it as `remote_url`.

Persist `remote_container_id` before polling so a restart resumes with `getStatus()`.

## 5. Media and limits

- 500 characters including hashtags; the config allows 1 hashtag (a Threads convention, not a
  hard API rule — raise it in `platforms.ts` if you disagree).
- Up to 20 carousel items; a carousel needs 2+.
- Images: JPEG/PNG/WebP up to 8MB. Video: MP4/MOV up to 5 minutes, 500MB.
- **250 posts per rolling 24 hours** per account.
- Text-only is allowed (unlike Instagram).
- Links are clickable.

## 6. Kinsopa env

```
THREADS_APP_ID=…
THREADS_APP_SECRET=…
```

## 7. Adapter checklist

- [ ] `validate()` — carousel 2–20, media types, 500 chars
- [ ] `publish()` — container → poll → `threads_publish`
- [ ] `getStatus()` — poll by container id after a restart
- [ ] `refreshToken()` — `th_refresh_token`, refresh at < 7 days
- [ ] `remote_url` built from username + media id
- [ ] 250/24h limit check
- [ ] data-deletion webhook (Meta style, `signed_request`)
- [ ] `live: true` after App Review

## 8. How to test

1. Connect a test Threads account; confirm the long-lived exchange stored the right expiry.
2. Publish text, image, video and a 3-item carousel.
3. Force an expiry (set `token_expires_at` in the past) and confirm a refresh succeeds.
4. Revoke the app in Threads settings and confirm the next publish marks the account
   `reconnect_needed`.
