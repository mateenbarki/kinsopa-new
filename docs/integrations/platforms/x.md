# X (Twitter) — hidden today, integrate later

**X is deliberately not visible anywhere in the product right now.** No grid, chip, filter,
preview, FAQ answer or pricing line mentions it. That is on purpose: X charges per post (and
more when a post contains a link), so it stays off until metering and per-plan allowances
exist.

This file is the integration plan for when you turn it back on.

> X changes its API tiers, pricing and endpoints frequently. Everything below is the shape of
> the work, not a guarantee of current terms.

---

## 1. How it is hidden (and how to unhide)

| Place | Current state |
| --- | --- |
| `shared/src/platforms.ts` → `HIDDEN_PLATFORM_KEYS` | Contains `'x'` |
| `shared/src/platforms.ts` → `PLATFORM_DISPLAY_ORDER` | Does not contain `'x'` |
| `VISIBLE_PLATFORM_KEYS` | Everything else; used by `GET /v1/platforms` and the Posts filter |
| `PLATFORM_CAPABILITIES.x` | Still present, with `live: false` — no UI reads it while hidden |
| `web/src/lib/postTypes.tsx` | X removed from the post-type platform lists |

To unhide, in order:

1. Remove `'x'` from `HIDDEN_PLATFORM_KEYS`.
2. Add `'x'` back to `PLATFORM_DISPLAY_ORDER` (it used to be first).
3. Add `'x'` back to `IMAGE_PLATFORMS` and the text post-type list in
   `web/src/lib/postTypes.tsx`.
4. Ship the adapter and set `live: true`.
5. Update the FAQ/pricing copy that mentions allowances.

Nothing else is needed: the icon paths, colours and preview layout for X were kept so the UI
renders correctly the moment it is visible again.

## 2. What you need before starting

- An X account, plus an X developer account: <https://developer.x.com>.
- A paid API tier (Free tier is extremely limited; Basic/Pro have monthly post caps, and
  enterprise is negotiated).
- A privacy policy URL and terms URL.

## 3. Create the developer app

1. developer.x.com → **Developer Portal** → **Projects & Apps** → create a Project, then an
   App inside it.
2. **User authentication settings → Set up**:
   - App permissions: **Read and write**
   - Type of App: **Web App, Automated App or Bot**
   - Callback URI: `https://api.kinsopa.com/v1/oauth/x/callback` (+ localhost)
   - Website URL: `https://kinsopa.com`
3. Copy the **OAuth 2.0 Client ID** and **Client Secret** into `X_CLIENT_ID` /
   `X_CLIENT_SECRET`.
4. Note the tier's monthly post cap — it becomes a product limit you must enforce.

## 4. OAuth 2.0 with PKCE

X requires PKCE (no client secret in the browser, but a secret is still used for the token
call):

```
GET https://twitter.com/i/oauth2/authorize
  ?response_type=code
  &client_id=<CLIENT_ID>
  &redirect_uri=https://api.kinsopa.com/v1/oauth/x/callback
  &scope=tweet.read%20tweet.write%20users.read%20offline.access
  &state=<single-use state>
  &code_challenge=<S256(verifier)>
  &code_challenge_method=S256
```

`oauth_states.code_verifier` already has a column — store the verifier there.

Token:

```
POST https://api.twitter.com/2/oauth2/token
Authorization: Basic base64(<CLIENT_ID>:<CLIENT_SECRET>)
Content-Type: application/x-www-form-urlencoded

grant_type=authorization_code&code=<code>&redirect_uri=<exact>&code_verifier=<verifier>
→ { access_token, refresh_token, expires_in: 7200, scope }
```

- Access token: 2 hours. Refresh token: long-lived but **rotates on every refresh**.
- Refresh: `grant_type=refresh_token&refresh_token=…` with the same Basic auth.
- Revoke: `POST https://api.twitter.com/2/oauth2/revoke` with `token=<access or refresh>`.

Identify the user:

```
GET https://api.twitter.com/2/users/me?user.fields=profile_image_url
→ { data: { id, name, username, profile_image_url } }
```

`id` → `external_id`; `name` → `display_name`; `username` is needed to build post links.

## 5. Publishing

**Text**

```
POST https://api.twitter.com/2/tweets
{ "text": "<body + hashtags>" }
→ { data: { id, text } }
```

Live link: `https://x.com/{username}/status/{id}`.

**Media** (v2 media upload, chunked for video):

```
POST https://api.twitter.com/2/media/upload
  { "media_type": "image/jpeg", "total_bytes": 123456, "media_category": "tweet_image" }
→ { data: { id, media_key } }

POST https://api.twitter.com/2/media/upload/{id}/append      (binary chunk, chunked for video)
POST https://api.twitter.com/2/media/upload/{id}/finalize
→ poll GET /2/media/upload?media_id={id} until `succeeded` (video takes minutes)
```

Then `POST /2/tweets { "text": "…", "media": { "media_ids": ["…"] } }`.

Limits: 280 characters (25,000 for premium accounts — do not advertise that), 4 images or one
video, 5MB images / 512MB video, 140 seconds max video.

## 6. Cost and metering — why it is off

- X bills per post written, with a higher rate for posts containing links.
- Before enabling, build: a per-plan monthly X allowance, a counter in `usage_records`
  (extend `usageKindEnum` with `'x_post'`), and a refusal with a clear message when the
  allowance is exhausted.
- Show the allowance in Billing/Usage, and never let a publish silently consume a paid post.

## 7. Compliance

- Data-deletion callback: implement X's compliance webhook
  (`POST /v1/webhooks/x/data-deletion`) and answer the challenge/verification flow.
- Respect the tier's rate limits; a 429 is retryable with backoff, a 403 (cap reached) is not.

## 8. Kinsopa env

```
X_CLIENT_ID=…
X_CLIENT_SECRET=…
```

## 9. Adapter checklist

- [ ] `validate()` — 280 chars, media count, link billing warning
- [ ] `publish()` — text, media upload → tweet
- [ ] `getStatus()` — media processing before the tweet
- [ ] `refreshToken()` — rotating refresh token
- [ ] `revoke()` — `/2/oauth2/revoke`
- [ ] per-plan allowance + `usage_records` metering
- [ ] unhide steps from §1
- [ ] `live: true` last

## 10. How to test

1. On a paid tier, connect a test account.
2. Post text, then an image, then a short video; confirm the links resolve.
3. Confirm the allowance counter increments once per post and refuses at the cap.
4. Refresh twice in a row (rotating tokens) and post again.
