# Facebook Pages

Post to the **Pages** a user administers. Personal profiles cannot be posted to through the
API. Capability config: `PLATFORM_CAPABILITIES.facebook` in `shared/src/platforms.ts`.

> Provider rules, review requirements and API versions change. Verify each number and
> permission against Meta's current documentation before you ship; this file records what to
> do, not a promise about Meta's UI.

---

## 1. What you need before starting

- A Facebook account, and a **Facebook Page** you administer (your test page is fine).
- A Meta developer account: <https://developers.facebook.com>.
- A business that can pass **Business Verification** (Meta requires it before App Review for
  `pages_manage_posts`). Start this early — it takes days.
- A privacy policy URL and terms URL on the public site (already at `/privacy`, `/terms`).

## 2. Create the developer app

1. developers.facebook.com → **My Apps** → **Create app**.
2. Use case: **Other** → app type **Business**.
3. Name it `Kinsopa`, pick your business portfolio.
4. In the app dashboard, add the products:
   - **Facebook Login for Business** (or Facebook Login) — for the OAuth flow.
   - Optional: **Webhooks** (only needed if you later consume page events).
5. **App settings → Basic**: copy `App ID` and `App secret` into
   `FACEBOOK_APP_ID` / `FACEBOOK_APP_SECRET`.
6. **Facebook Login → Settings → Valid OAuth Redirect URIs**: add
   `https://api.kinsopa.com/v1/oauth/facebook/callback`
   and `http://localhost:8787/v1/oauth/facebook/callback` for development.
7. Fill in the App Domains (`kinsopa.com`, `api.kinsopa.com`), privacy policy URL, terms URL,
   category and icon, or the app cannot go Live.

## 3. Permissions

| Permission | Why |
| --- | --- |
| `pages_show_list` | List the Pages the user manages |
| `pages_read_engagement` | Read basic Page data (name, avatar) |
| `pages_manage_posts` | Create posts on the Page |

All three need **advanced access** (App Review) for anyone outside the app's roles. Request
them under **App Review → Permissions and features**, with a screen recording showing: the
user clicks Connect, the Facebook consent screen, the account appearing in Kinsopa, writing a
post and publishing it to the Page.

## 4. OAuth

```
GET https://www.facebook.com/v23.0/dialog/oauth
  ?client_id=<APP_ID>
  &redirect_uri=https://api.kinsopa.com/v1/oauth/facebook/callback
  &state=<single-use state>
  &scope=pages_show_list,pages_read_engagement,pages_manage_posts
  &response_type=code
```

Exchange the code:

```
GET https://graph.facebook.com/v23.0/oauth/access_token
  ?client_id&redirect_uri&client_secret&code
→ { access_token, token_type, expires_in }
```

That token is short-lived (about an hour). Immediately exchange it for a long-lived user
token (~60 days):

```
GET https://graph.facebook.com/v23.0/oauth/access_token
  ?grant_type=fb_exchange_token&client_id&client_secret&fb_exchange_token=<short-lived>
```

Then read the Pages:

```
GET https://graph.facebook.com/v23.0/me/accounts
  ?fields=id,name,access_token,tasks,picture{url}
```

Each entry is a Page. **Store the Page access token**, not the user token, as the credential
for that account: Page tokens derived from a long-lived user token do not expire on their own.
Also store the Page id in `extra.pageId` and the `tasks` list — only accept a Page where the
user has `CREATE_CONTENT`.

If the user manages several Pages, either create one `social_accounts` row per Page (the
schema allows it: unique on `workspace_id + platform + external_id`) or let them pick one in
a follow-up screen. One row per Page is simpler and matches "several accounts per platform".

Token expiry: set `token_expires_at = null` for a Page token, `status = 'connected'`. If Meta
returns `expires_in`, honour it.

## 5. Publishing

Base: `https://graph.facebook.com/v23.0`

**Text or link post**

```
POST /{page-id}/feed
  message=<body + hashtags>
  link=<linkUrl>            // optional
→ { id: "<page-id>_<post-id>" }
```

Live link: `https://www.facebook.com/{page-id}/posts/{post-id}` — derive it from the returned
id (split on `_`).

**Single image**

```
POST /{page-id}/photos
  url=<signed public URL>   // or multipart `source`
  caption=<body>
  published=true
→ { id, post_id }
```

**Multiple images (up to 10)**

Upload each one unpublished, then attach them:

```
POST /{page-id}/photos   { url, published: false }   → { id }
POST /{page-id}/feed     { message, attached_media: [{media_fbid: id}, …] }
```

**Video**

```
POST /{page-id}/videos
  file_url=<signed public URL>   // or multipart `source` for smaller files
  description=<body>
  title=<first line>
→ { id }
```

Video processing is asynchronous: the video appears before it finishes encoding. Treat it as
`published` with a live link, and optionally poll
`GET /{video-id}?fields=status` if you want to show "processing".

Map errors: `(#190)` = token problem → account `reconnect_needed`; `(#32)` = rate limit →
retryable; `(#100)` with a media message = permanent failure.

## 6. Media and limits

From the capability config: 10 images up to 10MB each (JPEG/PNG/WebP), or one video up to
4GB and 4 hours. Images and video cannot be combined. Text-only is allowed. 63,206 characters.
No published `postsPer24h` cap — Meta rate-limits per app/Page instead (BUC), so treat HTTP
429 / `(#32)` as the signal.

## 7. Data deletion and compliance

- **Data Deletion Request URL** (required in App settings): point it at
  `https://api.kinsopa.com/v1/webhooks/facebook/data-deletion`. Meta sends a `signed_request`
  (base64url payload + HMAC-SHA256 with the app secret); verify it, delete that user's data,
  and return `{ url: "<status url>", confirmation_code: "<code>" }`.
- Respond to Meta's data-deletion status checks at that URL.
- Keep the privacy policy honest: we store tokens, account names and post text, not media.

## 8. Kinsopa env

```
FACEBOOK_APP_ID=…
FACEBOOK_APP_SECRET=…
API_PUBLIC_URL=https://api.kinsopa.com
```

With both set, `GET /v1/platforms` reports Facebook as `not_configured` until you flip
`live: true` in `PLATFORM_CAPABILITIES.facebook` — do that only after App Review approves.

## 9. Adapter checklist

- [ ] `validate()` — Page selected, media rules from the config, body length
- [ ] `publish()` — feed / photos / multi-photo / videos, using the Page token
- [ ] `remote_url` derived from the returned id
- [ ] `refreshToken()` — exchange the long-lived user token again; Page tokens rarely expire,
      so treat "no refresh needed" as the normal case
- [ ] `revoke()` — `DELETE /me/permissions` with the user token, then delete the row
- [ ] error code mapping (`190`, `32`, `100`)
- [ ] data-deletion webhook
- [ ] `live: true` after approval

## 10. How to test

1. In Development mode, only app roles can authorize — use your own account and test Page.
2. Publish a text post, an image post, a 3-image post and a video to the test Page.
3. Delete each post on Facebook and confirm Kinsopa still shows the stored link (we do not
   poll for deletion) — or add `getStatus()` later if you want live/deleted detection.
4. Expire the token by removing the app from the user's Facebook settings; confirm the next
   publish marks the account `reconnect_needed` and the UI asks to reconnect.
