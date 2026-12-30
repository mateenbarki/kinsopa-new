# LinkedIn

Posts to a member's **personal profile**. Company Pages need the Community Management API,
which is a separate approval — the app does not offer Pages yet. Capability config:
`PLATFORM_CAPABILITIES.linkedin`.

> LinkedIn's REST API versions monthly (`LinkedIn-Version` header) and retires old versions.
> Always send the current version and check the docs before shipping.

---

## 1. What you need before starting

- A LinkedIn account and a **LinkedIn Page** (LinkedIn requires an app to be associated with
  a Page, even for member posting).
- A LinkedIn developer account: <https://developer.linkedin.com>.
- For member posting, two self-serve products are enough — no manual review.

## 2. Create the app

1. developer.linkedin.com → **Create app**.
2. Name, LinkedIn Page (yours), app logo, legal agreement.
3. **Settings** tab: copy `Client ID` and `Primary Client Secret` into
   `LINKEDIN_CLIENT_ID` / `LINKEDIN_CLIENT_SECRET`.
4. **Auth** tab → **OAuth 2.0 settings** → Authorized redirect URLs:
   `https://api.kinsopa.com/v1/oauth/linkedin/callback` (+ localhost).
5. **Products** tab → request:
   - **Share on LinkedIn** → gives `w_member_social`
   - **Sign In with LinkedIn using OpenID Connect** → gives `openid`, `profile`
   Both are usually granted immediately.
6. Optional later: **Community Management API** for Page posting (manual approval, needs a
   verified company and a use case).

## 3. OAuth

```
GET https://www.linkedin.com/oauth/v2/authorization
  ?response_type=code
  &client_id=<CLIENT_ID>
  &redirect_uri=https://api.kinsopa.com/v1/oauth/linkedin/callback
  &state=<single-use state>
  &scope=openid profile w_member_social
```

Exchange (form-encoded):

```
POST https://www.linkedin.com/oauth/v2/accessToken
  grant_type=authorization_code, code, redirect_uri, client_id, client_secret
→ { access_token, expires_in, refresh_token?, refresh_token_expires_in? }
```

- Access token: **60 days**.
- Refresh token: only if the app has programmatic refresh enabled (not self-serve for every
  app). If you do not get one, the account simply needs a reconnect every ~53 days.

Identify the member:

```
GET https://api.linkedin.com/v2/userinfo
Authorization: Bearer <token>
→ { sub, name, given_name, picture }
```

`sub` is the member id → `social_accounts.external_id`. `name` → `display_name`,
`picture` → `avatar_url`.

Refresh (when available):

```
POST https://www.linkedin.com/oauth/v2/accessToken
  grant_type=refresh_token, refresh_token, client_id, client_secret
```

Set `status = 'expiring'` when fewer than 7 days remain and no refresh token exists, so the
UI prompts a reconnect before anything fails.

## 4. Publishing

LinkedIn uses the versioned REST API. Send both headers on every call:

```
Authorization: Bearer <token>
X-Restli-Protocol-Version: 2.0.0
LinkedIn-Version: 202601        # current YYYYMM; check LinkedIn's docs
```

**Text post**

```
POST https://api.linkedin.com/rest/posts
{
  "author": "urn:li:person:<sub>",
  "commentary": "<body + hashtags>",
  "visibility": "PUBLIC",
  "distribution": { "feedDistribution": "MAIN_FEED",
                    "targetEntities": [], "thirdPartyDistributionChannels": [] },
  "lifecycleState": "PUBLISHED",
  "isReshareDisabledByAuthor": false
}
→ 201, header `x-restli-id: urn:li:share:<id>`
```

Live link: `https://www.linkedin.com/feed/update/urn:li:share:<id>/` — store it as
`remote_url`.

**Image post**

```
# 1. register the upload
POST https://api.linkedin.com/rest/images?action=initializeUpload
{ "initializeUploadRequest": { "owner": "urn:li:person:<sub>" } }
→ { "value": { "uploadUrl": "…", "image": "urn:li:image:…" } }

# 2. PUT the bytes to uploadUrl (binary body)

# 3. post with the image
POST /rest/posts
{ …as above, "content": { "media": { "id": "urn:li:image:…", "altText": "<alt>" } } }
```

**Video** — same pattern with `/rest/videos?action=initializeUpload`, then upload the file in
parts, then post with `content.media.id`.

**Multiple images** — upload each, then reference them in
`content.multiImage.images[]` (max 20 as configured; verify LinkedIn's current cap).

Note: `commentary` has reserved characters — `( ) { } [ ] @ # * _ < > | ~` must be escaped
with a backslash in the "little text format". Escape them in the adapter or LinkedIn rejects
the post with a 400.

## 5. Media and limits

- 3,000 characters, 5 hashtags.
- Up to 20 images (10MB each, JPEG/PNG/GIF) or one video (200MB, 3 seconds–15 minutes).
- Images and video cannot be mixed.
- Text-only is allowed. Links are clickable.
- No published daily post cap; LinkedIn rate-limits per app/member.

## 6. Kinsopa env

```
LINKEDIN_CLIENT_ID=…
LINKEDIN_CLIENT_SECRET=…
```

## 7. Adapter checklist

- [ ] `validate()` — character count, media mix, escape reserved characters
- [ ] `publish()` — text, image (register → PUT → post), video, multi-image
- [ ] `refreshToken()` — only when a refresh token exists; otherwise throw
      `ReconnectRequired`
- [ ] `revoke()` — `POST https://www.linkedin.com/oauth/v2/revoke?token=…`
- [ ] `remote_url` from `x-restli-id`
- [ ] version header kept current (a stale version starts returning 426)
- [ ] `live: true` after a real post to your own profile

## 8. How to test

1. Connect your own profile; confirm `userinfo` returns `sub` and that the name/avatar show.
2. Publish a text post containing brackets and `@` to confirm escaping.
3. Publish a single image and a multi-image post.
4. Set the token expiry in the past with no refresh token → the account shows "Expiring" and
   then "Reconnect needed" rather than failing at publish time.
