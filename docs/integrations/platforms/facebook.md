# Facebook Pages (System-user access token)

Posts to **Facebook Pages**. Personal profiles cannot be posted to through the API.
Capability config: `PLATFORM_CAPABILITIES.facebook` in `shared/src/platforms.ts`.
Code: `api/src/services/oauth.ts` (`facebook` branch of `startConnection` /
`runComplete`, plus `refreshFacebookToken`).

> Provider rules, review requirements and API versions change. Verify each number and
> permission against Meta's current documentation before you ship; this file records what to
> do, not a promise about Meta's UI.

---

## 0. Two configurations in one Meta app

Kinsopa runs **two Facebook Login for Business configurations in the same Meta app**:

| | Instagram (existing, untouched) | Facebook (this document) |
| --- | --- | --- |
| Configuration | `1450561523524199` — "Instagram API (Unified Login)" | new, see §2 |
| Env key | `INSTAGRAM_LOGIN_CONFIG_ID` | `FACEBOOK_LOGIN_CONFIG_ID` |
| Token type | System-user access token (SUAT) | System-user access token (SUAT) |
| Asset requested | Instagram account | Facebook Page |
| Permissions | `instagram_basic`, `instagram_content_publish` | `pages_show_list`, `pages_read_engagement`, `pages_manage_posts` |
| Discovery | `/me/assigned_instagram_accounts` | `/me/assigned_pages` |
| Stored row | `platform = 'instagram'` | `platform = 'facebook'` |

They cannot be one configuration. A configuration fixes its token type, its assets and its
permissions when it is created, and Meta only offers an existing configuration to the
Instagram setup when it carries the **Instagram Login Compatible** label — which a
configuration that asks for Facebook Page assets does not get. Two configurations in one app
is the supported shape: Meta's own docs say *"You can create multiple configurations and
present them to different sets of users."*

Nothing about the Instagram configuration, its `config_id`, its tokens or its code path
changes when the Facebook configuration is added or edited.

## 1. What you need before starting

- A Facebook account, and access to a **business portfolio** that owns (or has been granted)
  the **Facebook Page** you want to post to.
- A Meta developer account: <https://developers.facebook.com>, with an admin role on the app.
- A business that can pass **Business Verification** (Meta requires it before App Review for
  `pages_manage_posts`). Start this early — it takes days.
- A privacy policy URL and terms URL on the public site (already at `/privacy`, `/terms`).

## 2. Create the Facebook configuration

1. developers.facebook.com → your app → **Facebook Login for Business → Configurations**.
2. **+ Create configuration** (not *Create from template*).
3. Name it `Kinsopa Facebook Pages`.
4. **Access token type: System-user access token.** Pick the token expiration you want; the
   default is a token that does not expire. A SUAT requires the authorization-code grant, so
   the login URL must send `response_type=code` — which the code does.
5. **Assets: Facebook Page.** This is the asset the client selects during login.
6. **Permissions:** `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`.
7. Save, then open the configuration and set **Redirect URL** to
   `https://api.kinsopa.com/v1/oauth/facebook/callback`
   (`http://localhost:8787/v1/oauth/facebook/callback` for development).
8. Copy the **Configuration ID** into `FACEBOOK_LOGIN_CONFIG_ID`.

Leave the Instagram configuration (`1450561523524199`) exactly as it is.

## 3. Permissions

| Permission | Why | SUAT support |
| --- | --- | --- |
| `pages_show_list` | List the Pages assigned to the system user | yes |
| `pages_read_engagement` | Read basic Page data (name, avatar) | yes |
| `pages_manage_posts` | Create posts on the Page | yes |

All three are listed by Meta as available with **Business Integration System User access
tokens** as well as user tokens. All three need **Advanced Access** (App Review) for anyone
outside the app's roles: **App Review → Permissions and features**, with a screen recording
showing the client connecting, choosing their portfolio and Page, the Page appearing in
Kinsopa, and a post published to it.

## 4. OAuth

```
GET https://www.facebook.com/v23.0/dialog/oauth
  ?client_id=<META_APP_ID>
  &config_id=<FACEBOOK_LOGIN_CONFIG_ID>
  &redirect_uri=https://api.kinsopa.com/v1/oauth/facebook/callback
  &state=<single-use state>
  &response_type=code
  &prompt=login
```

`config_id` replaces `scope`: the permissions and the asset come from the configuration.
`prompt=login` keeps the account picker on screen for a browser that already has a Facebook
session.

Exchange the code — same Facebook Login for Business endpoint as Instagram, with the Meta
app credentials:

```
GET https://graph.facebook.com/v27.0/oauth/access_token
  ?client_id=<META_APP_ID>
  &client_secret=<META_APP_SECRET>
  &redirect_uri=<the exact URI the authorize request sent>
  &code=<code>
→ { access_token, token_type, expires_in? }
```

The result is a **Business Integration System User access token**, not a user token. There is
no second `fb_exchange_token` call: the lifetime is whatever the configuration sets.

## 5. Page discovery

The token belongs to the client's business portfolio, so `/me` is the business integration
system user, not a person. Read the Pages the client assigned to it:

```
GET https://graph.facebook.com/v27.0/me?fields=client_business_id
GET https://graph.facebook.com/v27.0/me/assigned_pages
  ?fields=id,name,tasks,picture{url}
```

`/{user-id}/assigned_pages` is the edge Meta documents for this token: *"Pages that are
assigned to this business scoped user"*. It returns each Page's `id`, `name`, `tasks` and
`permitted_tasks`.

**This step stores no Page access token.** The edge documents no `access_token` field, so the
SUAT is what is stored. It is not what publishes: see §6.

`/me/accounts` is the **user**-token edge (user access token → Page access tokens). It is not
used on this path and returns nothing useful for a SUAT.

Store the **client business id** with the account: it is what re-issues the token (§7).

Kinsopa stores one `social_accounts` row per assigned Page (`platform = 'facebook'`,
`external_id = <page-id>`), and every row carries the same SUAT, because the token is scoped
to the business portfolio rather than to one Page. A Page whose `tasks` do not include
`CREATE_CONTENT` is skipped, not treated as an error. Account metadata holds
`pageId`, `loginType: 'facebook-unified'`, `configId` and `clientBusinessId`.

## 6. Publishing

Base: `https://graph.facebook.com/v23.0` (`graph-video.facebook.com` for `/videos`); Meta supports
v23.0 until 8 October 2027.

**Token: the Page's own, never the SUAT.** Meta's references for `/feed`, `/photos`, `/videos` and
`/video_reels` all ask for a Page access token. With a user or
system-user token, `/photos` answers `(#200) The
permission(s) publish_actions are not available. It has been deprecated.` Nothing asks for that
permission and it cannot be granted: the message means the wrong kind of token was sent. Before
every publish and every status check the adapter therefore reads the token from the Page:

```
GET /{page-id}?fields=access_token      // with the stored SUAT
→ { access_token, id }
```

It is used for that one attempt and never stored, so accounts connected earlier need no reconnect.
No token in the answer fails the post with `page_token_unavailable`; an id that belongs to a person
fails it with `personal_profile_unsupported`. Neither sends anything.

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

**Reel (vertical, up to 90 seconds) and video story**

Every phase checked on 2 January 2027 against Meta's
[Reels Publishing API](https://developers.facebook.com/documentation/video-api/guides/reels-publishing)
and [Stories API](https://developers.facebook.com/documentation/video-api/page-stories-api). Stories
use `video_stories` where Reels use `video_reels`.

| Phase | Method and endpoint | Sent |
| --- | --- | --- |
| Create, start the upload session | `POST graph.facebook.com/{page-id}/video_reels` | `upload_phase=start` → `video_id`, `upload_url` |
| Upload the bytes | `POST` to `upload_url` (`rupload.facebook.com/video-upload/…`) | headers `Authorization: OAuth …`, `offset: 0`, `file_size`, `Content-Type: application/octet-stream`; body: the file |
| Publish | `POST graph.facebook.com/{page-id}/video_reels` | `upload_phase=finish`, `video_id`, `video_state=PUBLISHED`, `description` |
| Status | `GET graph.facebook.com/{video-id}` | `fields=status,permalink_url` |

Creating the Reel and starting its upload session are one call. The upload used to be sent as `PUT`,
which Meta documents nowhere for this host. TikTok's upload URL is a different case: it does
require `PUT`.

A Reel is live only when `status.publishing_phase.publish_status` is `published`. A permalink exists
before that. An error is reported on the phase it happened in, while `video_status` can still read
`processing`.

Map errors: `(#190)` = token problem → account `reconnect_needed`; `(#32)` = rate limit →
retryable; `(#100)` with a media message = permanent failure. A `(#190)` whose message says a
**Page access token is required** would mean this token model does not work for that endpoint
— log the full Graph error fields (`code`, `error_subcode`, `fbtrace_id`) and fall back to the
user-token flow rather than guessing.

> Meta's Pages API guide still describes publishing with a **Page access token** obtained from
> a user token, while its access-token reference says system user tokens act on Pages. The
> code takes the second, documented statement; §11 records exactly what is verified and what
> is not.

## 7. Token storage, re-authorization and lifecycle

- **Storage**: the SUAT lives only in `social_credentials` (AES-256-GCM sealed bundle:
  `accessToken`, `expiresAt`, `scope`, `extra`), never in a route response, a log or the
  client. `token_expires_at` mirrors `expiresAt` so the UI can show "Expiring" without
  decrypting.
- **Non-expiring by default.** A SUAT from a configuration with no expiry has
  `expiresAt: null` and `status = 'connected'`.
- **Refresh** (`refreshFacebookToken(accountId)`): `POST
  /{client_business_id}/system_user_access_tokens` with the app access token
  (`app_id|app_secret`) and `fetch_only=true`, re-issuing the existing token instead of
  creating another one. Called only when the configuration sets an expiry; it returns the new
  expiry, or `null` when the provider refuses and the account is marked `reconnect_needed`.
- **Revocation**: the client removing Kinsopa from their business portfolio, or moving the
  Page to another portfolio, kills the token. The next call fails with `(#190)` → mark
  `reconnect_needed` and ask the client to connect again; do not retry in a loop.
- **Disconnect**: `disconnectAccount` deletes the row and its credentials. Facebook has no
  per-account revoke call for a SUAT, so nothing is sent to Meta.
- **Separation**: Facebook rows and bundles are keyed by `platform = 'facebook'` and
  `loginType: 'facebook-unified'`; Instagram rows use `platform = 'instagram'` and
  `loginType: 'instagram-unified'`. Neither refresh function touches the other platform.

## 8. Media and limits

From the capability config: 10 images up to 10MB each, or one video up to 4GB and 4 hours.
Images and video cannot be combined. Text-only is allowed. 63,206 characters.

- Page photos accept `.jpeg`, `.png`, `.gif`, `.tiff`, `.bmp` — **not WebP**. Kinsopa accepts
  WebP and the browser converts it to JPEG.
- Meta publishes no photo-count cap, no feed-video size/duration limit and no text limit on
  the reference pages; the numbers above are product limits, and the provider's error is
  shown per target if a Page rejects one.
- Facebook Reels are capped at 30 API-published posts per 24 hours.
- No published `postsPer24h` cap for feed posts — Meta rate-limits per app/Page instead
  (BUC: `4800 × engaged users` in 24 h), so treat HTTP 429 / `(#32)` as the signal.

## 9. Data deletion and compliance

- **Data Deletion Request URL** (required in App settings): point it at
  `https://api.kinsopa.com/v1/webhooks/facebook/data-deletion`. Meta sends a `signed_request`
  (base64url payload + HMAC-SHA256 with the app secret); verify it, delete that user's data,
  and return `{ url: "<status url>", confirmation_code: "<code>" }`.
- Respond to Meta's data-deletion status checks at that URL.
- Keep the privacy policy honest: we store tokens, account names and post text, not media.

## 10. Kinsopa env

```
FACEBOOK_APP_ID=…
FACEBOOK_APP_SECRET=…
FACEBOOK_LOGIN_CONFIG_ID=…     # config_id from §2
API_PUBLIC_URL=https://api.kinsopa.com
```

All three Facebook keys must be present, or `GET /v1/platforms` reports Facebook as
`not_configured` and the connect route refuses with 503. Publishing still stays off until
`live: true` in `PLATFORM_CAPABILITIES.facebook` — that is already on for Facebook; flip it
back if the app is not approved.

## 11. What was verified, and how

Recorded when this flow was built, against Meta's documentation of 2026-11/2027-01.

| Question | Answer | Evidence |
| --- | --- | --- |
| Which edge lists Pages for a client-business SUAT? | `GET /me/assigned_pages` (a.k.a. `/{user-id}/assigned_pages`) | Graph API reference v27.0, *User Assigned Pages*: "Pages that are assigned to this business scoped user"; the added node fields are `tasks` and `permitted_tasks` — no `access_token` |
| Do the Page permissions work with a SUAT? | Yes — `pages_show_list`, `pages_read_engagement`, `pages_manage_posts` are all ✓ in the SUAT column | Facebook Login for Business, *Supported permissions* table |
| Does a SUAT act on Pages directly? | Yes, by Meta's access-token reference: system user tokens "perform programmatic, automated actions on Ad objects or Pages" and endpoints check the identified user's access | *Access Tokens for Meta Technologies*, System User Access Tokens |
| Does adding a second configuration invalidate tokens issued by the Instagram one? | No — tokens are issued per configuration at login, and Meta documents multiple configurations in one app as a supported, expected setup. The only token invalidation Meta documents is the **app-level** switch from Facebook Login to Facebook Login for Business (which this app already made), and permissions a configuration requests that Facebook Login for Business does not support | Facebook Login for Business: *Create a configuration*, *Potential breaking changes* |
| Can a SUAT publish to a Page? | **Do not rely on it.** A production post was refused with `(#200) … publish_actions`. The adapter now sends the Page's own token (§6) | Production error, January 2027; Page `photos`, `videos` and Reels references: "A Page access token requested by a person who can perform the CREATE_CONTENT task"; *Page* reference, field `access_token` |

**Still to confirm with a live token** (nothing here can be settled from the sandbox — no
Meta credentials exist in it):

1. `GET /me/assigned_pages?fields=id,name,tasks,picture{url}` with a real SUAT from the
   configuration in §2. An empty `data` means the client did not assign a Page to the system
   user during login, not that the endpoint is wrong — check the business portfolio's
   **System users → assigned assets**.
2. `GET /{page-id}?fields=access_token` with the same SUAT, then one photo with the token it
   returns. Some developers report the `publish_actions` answer on `/photos` even with a Page
   token ([thread](https://developers.facebook.com/community/threads/1003732435611170/)), without an
   answer from Meta. If that happens here, the cause is on Meta's side: check that the app is Live,
   that the three permissions have Advanced Access, and give Meta the
   `traceId` of the `publish.facebook_refused` log line.
3. Creating the second configuration and re-running an Instagram connect, to see the existing
   Instagram tokens still work. Nothing in Meta's docs says they would not, but a live check
   is one click.

## 12. How to test

1. In Development mode, only app roles can authorize — use your own account, portfolio and
   test Page.
2. Connect, and confirm each assigned Page appears on Connections with the business-portfolio
   name behind it.
3. Publish a text post, an image post, a 3-image post and a video to the test Page.
4. Remove the app from the portfolio in Business settings; confirm the next publish marks the
   account `reconnect_needed` and the UI asks to reconnect.
5. Reconnect Instagram afterwards and confirm the Instagram account still connects — the two
   configurations must not interfere.
