# Instagram (Business or Creator, Unified Login)

Publishes to an Instagram **Business or Creator** account through **Instagram API with
Unified Login** — the setup Meta recommends for new integrations and the only one a newly
created app can use. The client logs in with **Instagram** (the same dialog also offers
Facebook), chooses their business portfolio and the Instagram account to share, and **no
Facebook Page is involved**. Facebook Pages stay a separate integration (`facebook.md`).
Capability config: `PLATFORM_CAPABILITIES.instagram`.

> Instagram changes its publishing API and review rules regularly. Verify endpoints and
> limits against Meta's current docs before shipping.

---

## 1. Why Unified Login

Meta's Instagram Platform has three setups. Only Unified Login is available to apps created
now, and it is the only one that both keeps the Instagram-native login and drops the Page:

| | **Instagram API with Unified Login** (this repo) | Instagram API with Instagram Login | Instagram API with Facebook Login |
| --- | --- | --- | --- |
| Client logs in with | **Instagram or Facebook** | Instagram | Facebook |
| Facebook Page | **Not required** | Not required | Required |
| Business portfolio | **Required** (client picks one) | Not required | Depends |
| App Dashboard | **API setup with Unified login** | API setup with Instagram login | Facebook Login for Business |
| App credentials | **Meta app ID + app secret** | Instagram app ID + secret | Meta app ID + secret |
| Login parameter | **`config_id`** | Instagram app ID + scopes | `config_id` / scopes |
| Access token | **Business Integration System User access token** | Instagram user token (60 days) | User or Page token |
| API host | **`graph.facebook.com`** | `graph.instagram.com` | `graph.facebook.com` |
| Permissions | **`instagram_*`** | `instagram_business_*` | `instagram_*` + Page permissions |

Two things follow from that table, and both are deliberate:

- **New apps cannot set up "Instagram API with Instagram Login"** any more, so the
  `instagram.com/oauth/authorize` flow and the `api.instagram.com` code exchange are gone
  from this repo. Legacy flows such as `instagram.com/consent/?flow=ig_biz_login_oauth`
  (what Post Bridge uses) are not offered to newly created apps either.
- **Unified Login still gives the Instagram-first experience.** Its dialog is Facebook
  Login for Business, but it lists *Log in with Instagram* next to Facebook, so the client
  authenticates with their Instagram account. We send `prompt=login` so that option is
  always shown, even when the browser already has a Facebook session.

## 2. What you need

**In the App Dashboard**

- A Meta app with the **Manage messaging & content on Instagram** use case, owned by a
  **business portfolio** (the *API setup with Unified login* tab only appears for those),
  and using **Facebook Login for Business** (new business apps do by default).
- Admin role on the app.
- An HTTPS redirect URL you control, and an HTTPS webhook endpoint.
- App Review: **Advanced Access** for the `instagram_*` permissions in your configuration.
  Standard Access is enough to test with people who have a role on the app.

**On the client side**

- An Instagram **professional** account (Business or Creator).
- A **business portfolio** to select during login. Meta attaches one to professional
  accounts automatically; a client with no portfolio cannot finish onboarding.
- No Facebook Page. None is requested, read or stored.

## 3. Configure the app

1. App Dashboard → **Use cases → Manage messaging & content on Instagram → Customize** →
   **API setup with Unified login**.
2. **Step 1 — Configure your app → Create new configuration.** A configuration is the list
   of permissions and assets you ask for; its ID is the `config_id`.
   - **Edit permissions** to exactly: `instagram_basic`, `instagram_content_publish`.
     (`instagram_basic` and `instagram_manage_messages` are always included by default —
     remove `instagram_manage_messages`, the comments, and the ads permissions if Kinsopa
     does not use them; every extra permission is extra App Review.)
   - Leave the asset list to **an Instagram account** (the ad account is optional for the
     client, but it still asks — remove it if you can).
   - **Redirect URL**: `https://api.kinsopa.com/v1/oauth/instagram/callback`
     (plus `http://localhost:8787/v1/oauth/instagram/callback` for local work). It must
     match `callbackUrl('instagram')` exactly.
   - **Use this configuration**, then copy the **`config_id`** (the number in the generated
     Login URL after `config_id=`) → `INSTAGRAM_LOGIN_CONFIG_ID`.
   - The preview also shows whether this configuration's access token expires. Kinsopa works
     either way; leave the default (non-expiring) unless you have a reason.
3. **Step 3 — Configure webhooks**: use the **Instagram** object on the Meta app (not the
   "API setup with Instagram login" one) and subscribe to the fields you need.
4. **Step 4 — App Review**: request Advanced Access for `instagram_basic` and
   `instagram_content_publish`, then switch the app to Live.
5. Test accounts: **Step 2 → Add account** invites an Instagram professional account as an
   Instagram Tester; accept it in Instagram → Settings → Website permissions → Apps and
   websites → Tester Invites.

## 4. Kinsopa env

```
INSTAGRAM_APP_ID=…            # Meta app ID (same app as Facebook, NOT the Instagram App ID)
INSTAGRAM_APP_SECRET=…        # Meta app secret
INSTAGRAM_LOGIN_CONFIG_ID=…   # config_id of the Instagram configuration from step 3.2
```

All three are required: with any missing, the Connections card says "Not available" and
names the missing variables instead of offering a Connect button that cannot work.

## 5. OAuth flow (what the code does)

Files: `api/src/services/oauth.ts` (`startConnection`, `runComplete`,
`exchangeInstagramCode`, `fetchInstagramAccounts`), `api/src/routes/oauth.ts`.

**a. Start** — `POST /v1/workspaces/:workspaceId/connections/instagram/start` creates the
single-use `oauth_states` row and returns:

```
https://www.facebook.com/v23.0/dialog/oauth
  ?client_id=<INSTAGRAM_APP_ID>          ← the Meta app ID
  &config_id=<INSTAGRAM_LOGIN_CONFIG_ID>
  &redirect_uri=<API_PUBLIC_URL>/v1/oauth/instagram/callback
  &response_type=code
  &prompt=login                          ← always show the Instagram option
  &state=<single-use state>
```

No `scope` is sent: the permissions come from the configuration. `display=popup` is
deliberately omitted — we navigate the whole window, not a popup.

**b. What the client sees** — *Log in with Instagram* (or Facebook, which we allow), then
choose a business portfolio, then the Instagram account to share, then approve.

**c. Callback** — the browser returns to `GET /v1/oauth/instagram/callback?code&state`. A
cancelled flow arrives as `?error=access_denied`, mapped to the `denied` reason.

**d. Exchange the code** — server to server, with the **Meta app** credentials:

```
GET https://graph.facebook.com/v27.0/oauth/access_token
  ?client_id=<INSTAGRAM_APP_ID>
  &client_secret=<INSTAGRAM_APP_SECRET>
  &redirect_uri=<API_PUBLIC_URL>/v1/oauth/instagram/callback
  &code=<code>
→ { "access_token": "…", "token_type": "bearer" }
```

`redirect_uri` is required by this endpoint and must be the exact URI the authorize request
sent — it is built from the same `callbackUrl('instagram')` call, so the two cannot drift.
Omitting it makes Meta reject the code (`OAuthException`) and the connection fails before any
account is read. Meta's Unified Login page shows the exchange without `redirect_uri`; the
endpoint's own parameter reference (Facebook Login → Manually Build a Login Flow) requires it.

The result is a **Business Integration System User access token**: it belongs to the
client's business portfolio, not to the person who logged in, and it covers every asset they
shared.

**e. Identify the accounts** — the token is not an Instagram account token, so `/me` is the
business integration system user:

```
GET https://graph.facebook.com/v27.0/me?fields=client_business_id
→ { "client_business_id": "<CLIENT_BUSINESS_ID>", "id": "<APP_SCOPED_ID>" }

GET https://graph.facebook.com/v27.0/me/assigned_instagram_accounts?fields=id,username
→ { "data": [ { "id": "<INSTAGRAM_ACCOUNT_ID>", "username": "…" } ] }
```

One stored account per shared Instagram account — a client can share several and the single
token covers all of them. No Instagram account shared → `no_accounts`.

**f. Store it.** `social_accounts`: `external_id = <INSTAGRAM_ACCOUNT_ID>`,
`display_name = @username`, `scopes` from the capability config,
`token_expires_at` from the exchange (null when the configuration's token does not expire),
`metadata = { igUserId, loginType: 'instagram-unified', configId, clientBusinessId }`.
`social_credentials` holds the sealed bundle with the token, its `expiresAt` and the same
`extra` ids.

**g. Redirect** to `WEB_ORIGIN + redirect_to` with `?connected=instagram`, or
`?connect=failed&platform=instagram&reason=<denied|expired|no_accounts|not_configured|provider_error>`.
No token, code or provider body ever reaches the URL or the logs.

**h. When a provider call fails** the callback still redirects, and one line is logged with
the exception name, message and stack plus — for a Graph rejection — the step
(`token exchange` / `account lookup`), the HTTP status and Meta's `code`, `error_subcode`,
`type`, `message` and `fbtrace_id`. The authorization code, the access token and the app
secret are never logged (credential-shaped query values are scrubbed from messages and
stacks). Reading that line is the fastest way to tell a wrong app secret (`code 101`,
`Error validating client secret`) from a redirect-URI mismatch or a missing permission.

## 6. Tokens, expiry and refresh

- The access token type is chosen in the configuration. Meta's default for a Business
  Integration System User token is **no expiry**, in which case `token_expires_at` is null
  and nothing needs refreshing.
- If the configuration does set an expiry, `refreshInstagramToken(accountId)` in
  `api/src/services/oauth.ts` re-issues it through the Business Integration System User
  Access Token API, using the stored `client_business_id`:

```
POST https://graph.facebook.com/v27.0/<CLIENT_BUSINESS_ID>/system_user_access_tokens
  access_token=<INSTAGRAM_APP_ID>|<INSTAGRAM_APP_SECRET>   ← app access token
  fetch_only=true
  scope=instagram_basic,instagram_content_publish
→ { "access_token": "…" }
```

  It returns `{ expiresAt }` (null when the new token does not expire), or `null` when the
  account has to be connected again — a refused call marks the account `reconnect_needed`
  and is never retried in a loop.
- A token also stops working when the client removes our app from their business portfolio
  or moves the Instagram account to another portfolio. Graph error `190` on any call means:
  refresh once, then `reconnect_needed`.
- Accounts stored by the retired Instagram Login flow (`loginType: 'instagram'`) cannot be
  refreshed this way and must reconnect. Nothing was ever connected in production, but the
  guard is kept so a stale row fails loudly instead of silently.

## 7. Publishing — container, then publish

Every call uses `graph.facebook.com`, the Business Integration System User token, and the
**Instagram account ID** from `assigned_instagram_accounts` in the path. Permissions:
`instagram_basic`, `instagram_content_publish`. Instagram fetches the media from a public
URL, so the media relay's signed link is required (`media-relay.md`).

**Single image**

```
POST https://graph.facebook.com/v27.0/<IG_ID>/media
  image_url=https://api.kinsopa.com/v1/media/<id>?exp=…&sig=…
  caption=<body + hashtags>
→ { id: "<creation-id>" }
```

**Carousel (2–20)**

```
# one container per item
POST /<IG_ID>/media  { image_url, is_carousel_item: true }   → id ×N
# the carousel container
POST /<IG_ID>/media  { media_type: "CAROUSEL", children: "<id,id,…>", caption }
→ { id }
```

**Reel / video**

```
POST /<IG_ID>/media
  media_type=REELS
  video_url=<signed URL>
  caption=…
  share_to_feed=true
→ { id }
```

**Wait for the container** — poll until it is finished or errors:

```
GET /<creation-id>?fields=status_code,status
→ status_code: EXPIRED | ERROR | FINISHED | IN_PROGRESS | PUBLISHED
```

Poll every 5 seconds, give up after ~5 minutes (`processing` → `failed` with a clear message).

**Publish**

```
POST /<IG_ID>/media_publish  { creation_id }
→ { id: "<media-id>" }
```

**Live link** — the media id is not a URL:

```
GET /<media-id>?fields=permalink
```

Store the permalink as `remote_url`. This is the reason `getStatus()`/post-publish lookup
matters for Instagram: without it the Posts screen has no link.

**Rate limit** — `GET /<IG_ID>/content_publishing_limit` reports usage; 100 API-published
posts per rolling 24 hours per account, carousels counting as one. Enforce it before
queueing.

Error mapping: `9007` / `2207026` (media not ready) → keep polling; `36003` (aspect ratio) →
permanent failure with the aspect hint; `4` / `17` (rate limit) → retryable; `190` → token
(refresh, then `reconnect_needed`).

Resumable video uploads (`upload_type=resumable`) exist only for Facebook Login for
Business and are not part of this setup — upload video by public URL.

## 8. Media and limits

- **JPEG only.** Convert PNG/WebP with `sharp` before upload and say so in the preview
  (`requiresJpeg: true` in the config).
- Images up to 8MB, aspect ratio between 4:5 and 1.91:1.
- Video: MP4/MOV, 3 seconds to 15 minutes, up to 300MB for a feed post or Reel (story video
  is 100MB, 3–60 s). Reels allow an aspect ratio up to 10:1; story video starts at 0.1:1.
- **No text-only posts** — at least one image or video is mandatory.
- 2,200 characters, 30 hashtags, links are not clickable (the composer already says so).
- Shopping tags and filters are not available through the API.

## 9. Adapter checklist

- [ ] `validate()` — media required, JPEG, aspect, 2–20 carousel items, caption length
- [ ] `publish()` — create container(s), persist `remote_container_id`, poll, publish
- [ ] `getStatus()` — resume polling after a restart using the container id
- [ ] `remote_url` from `permalink`
- [ ] `refreshToken()` — `refreshInstagramToken` (see §6)
- [ ] `revoke()` — remove our app from the client's business portfolio, or
      `DELETE /<IG_ID>/subscribed_apps` and drop the token
- [ ] daily limit check (`content_publishing_limit`; `quota_total` reports 50, while the
      rate-limit section of Meta's guide says 100 — plan for 50)
- [ ] Instagram data-deletion webhook on the Meta app's Instagram object

## 10. How to test

1. Use a **Creator** account with no Facebook Page — that is the case this integration
   exists for — plus a Business account, both added as Instagram Testers in Development mode.
2. Connect: the dialog must offer *Log in with Instagram*; after login pick the business
   portfolio and the account. The account must appear with its `@username`.
3. Connect a second time from the same client and share **two** accounts: both must be
   stored, and one token must cover both.
4. Cancel the dialog: the Connections page must say the connection was cancelled.
5. Publish: single image, 3-image carousel, a Reel, and a post with a PNG (confirm it is
   converted to JPEG and the preview said so).
6. Try a text-only post — the composer must block it before any API call.
7. Try a 21-image carousel — blocked with the exact limit.
8. Kill the API mid-poll and restart: `getStatus()` must finish the publish without
   double-posting.
9. Remove the app from the client's business portfolio, then publish: the variant must end
   `needs_review` with a reconnect prompt, not a retry loop.
