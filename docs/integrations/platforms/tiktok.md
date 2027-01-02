# TikTok

Posts videos and photo carousels through the **Content Posting API**. An unaudited app can
only post privately (`SELF_ONLY`). Capability config: `PLATFORM_CAPABILITIES.tiktok`.

> TikTok's posting API, its required UI fields and its audit rules change often. Follow
> TikTok's current Content Sharing Guidelines in full — they are mandatory, not advice.

---

## 1. What you need before starting

- A TikTok account (a dedicated test account is best).
- A TikTok developer account: <https://developers.tiktok.com>.
- A **verified domain** if you want photo posts (they are pulled from a URL).
- A privacy policy URL on the public site.

## 2. Create the app

1. developers.tiktok.com → **Manage apps** → **Connect an app**.
2. Add products: **Login Kit** and **Content Posting API**.
3. Configure the redirect URI:
   `https://api.kinsopa.com/v1/oauth/tiktok/callback` (+ localhost).
4. Scopes: `user.info.basic`, `video.publish`, `video.upload`.
5. Copy **Client key** and **Client secret** into `TIKTOK_CLIENT_KEY` /
   `TIKTOK_CLIENT_SECRET`.
6. Set the app's privacy policy URL and terms URL, or the app cannot be submitted for audit.
7. Submit for **audit** to leave sandbox/private-only mode.

## 3. OAuth (PKCE)

```
GET https://www.tiktok.com/v2/auth/authorize/
  ?client_key=<CLIENT_KEY>
  &scope=user.info.basic,video.publish,video.upload
  &response_type=code
  &redirect_uri=https://api.kinsopa.com/v1/oauth/tiktok/callback
  &state=<single-use state>
  &code_challenge=<S256(verifier)>
  &code_challenge_method=S256
```

Exchange (form-encoded):

```
POST https://open.tiktokapis.com/v2/oauth/token/
  client_key, client_secret, code, grant_type=authorization_code, redirect_uri
→ { access_token, expires_in: 86400, refresh_token, refresh_expires_in: 31536000,
    open_id, scope, token_type }
```

- Access token: 24 hours. Refresh token: 365 days, **and it rotates on every refresh** — store
  the new one or the account breaks.
- `open_id` → `social_accounts.external_id`.

Refresh:

```
POST https://open.tiktokapis.com/v2/oauth/token/
  client_key, client_secret, grant_type=refresh_token, refresh_token
```

Revoke: `POST https://open.tiktokapis.com/v2/oauth/revoke/` with the access token.

Profile:

```
GET https://open.tiktokapis.com/v2/user/info/?fields=open_id,union_id,avatar_url,display_name
```

## 4. Before every post: creator info

TikTok requires the posting screen to show the creator's details and available privacy
options, fetched live:

```
POST https://open.tiktokapis.com/v2/post/publish/creator_info/query/
Authorization: Bearer <token>
→ { data: { creator_username, creator_nickname, creator_avatar_url,
            privacy_level_options: ["PUBLIC_TO_EVERYONE","MUTUAL_FOLLOW_FRIENDS",
                                    "FOLLOWER_OF_CREATOR","SELF_ONLY"],
            max_video_post_duration_sec,
            comment_disabled, duet_disabled, stitch_disabled } }
```

The composer must then:

- show the nickname and avatar,
- offer only the returned privacy options, with **no default selected**,
- check the video length against `max_video_post_duration_sec`,
- leave comment/duet/stitch **unchecked** (enabled) unless the user changes them,
- keep commercial-content disclosure **off** by default,
- show the text **"By posting, you agree to TikTok's Music Usage Confirmation"**,
- show a preview.

That is why `tiktok` is the platform with the most `options` on the variant.

### Commercial content disclosure

`post_info` carries two independent booleans, and they are not interchangeable:

| Field | Composer checkbox | Means |
| --- | --- | --- |
| `brand_organic_toggle` | "Your brand is being promoted" | the creator is promoting their own business |
| `brand_content_toggle` | "This is a paid partnership" | the creator is paid by a third-party brand |

Both default to off, and either, both or neither may be sent. Kinsopa stores them on the
variant as `brandOrganicToggle` and `brandContentToggle` and passes them through unchanged on
both the video init and the photo init call.

The composer had the two boxes swapped before `TIKTOK_DISCLOSURE_VERSION = 2`
(`shared/src/platforms.ts`), so a value saved then names the wrong disclosure. Options written
since carry `commercialDisclosureVersion: 2`; a saved or scheduled post that holds a disclosure
without that marker is refused with `commercial_disclosure_unconfirmed` rather than published
with a disclosure nobody can vouch for, and the composer drops the old values and asks the user
to tick the right box again.

## 5. Publishing a video — direct post

```
POST https://open.tiktokapis.com/v2/post/publish/video/init/
{
  "post_info": {
    "title": "<caption, ≤2200 chars>",
    "privacy_level": "SELF_ONLY",
    "disable_comment": false,
    "disable_duet": false,
    "disable_stitch": false,
    "video_cover_timestamp_ms": 1000
  },
  "source_info": {
    "source": "FILE_UPLOAD",
    "video_size": 12345678,
    "chunk_size": 10485760,
    "total_chunk_count": 2
  }
}
→ { data: { publish_id, upload_url } }
```

Then `PUT` the bytes to `upload_url` with `Content-Range` headers (chunks of at least 5MB,
except the last; a single chunk is fine for small files). Then poll:

```
POST https://open.tiktokapis.com/v2/post/publish/status/fetch/
{ "publish_id": "<publish_id>" }
→ { data: { status: "PROCESSING_UPLOAD" | "PROCESSING_DOWNLOAD" | "PUBLISH_COMPLETE"
                  | "FAILED", fail_reason, publicaly_available_post_id: [ids] } }
```

Store `publish_id` in `remote_container_id` before polling. The live link is
`https://www.tiktok.com/@{username}/video/{id}` using the id from
`publicaly_available_post_id` (TikTok's own spelling) and the stored username.

**Inbox upload** (`/v2/post/publish/inbox/video/init/`) is the alternative: it sends the video
to the user's TikTok inbox for them to finish in the app. Use it only if you want a
"finish on TikTok" flow; direct post is what this product promises.

## 6. Publishing photos

```
POST https://open.tiktokapis.com/v2/post/publish/content/init/
{
  "media_type": "PHOTO",
  "post_mode": "DIRECT_POST",
  "post_info": { "title": "…", "description": "…", "privacy_level": "…",
                 "auto_add_music": true },
  "source_info": { "source": "PULL_FROM_URL",
                   "photo_cover_index": 0,
                   "photo_images": ["https://api.kinsopa.com/v1/media/relay/<workspace>/<asset>?exp=…&sig=…"] }
}
```

`media_type` and `post_mode` are both required, and only on this endpoint: without either TikTok
answers `Invalid media_type or post_mode`. `DIRECT_POST` publishes and needs the `video.publish`
scope; `MEDIA_UPLOAD` leaves a draft in the user's inbox and needs `video.upload`. Kinsopa only
posts directly.

TikTok downloads the photos itself. Its rules
([Media Transfer Guide](https://developers.tiktok.com/doc/content-posting-api-media-transfer-guide)):
HTTPS, no redirect, a domain or URL prefix verified for the app, and reachable until the download
ends, which TikTok gives up on after an hour. A presigned link to R2 fails the domain rule, because
`r2.cloudflarestorage.com` belongs to Cloudflare. Photos therefore go through the API:

- `GET /v1/media/relay/<workspace>/<asset>` streams the file from R2, with `Content-Type`,
  `Content-Length` and byte ranges. It answers `200` or `206` itself and never redirects.
- The signature covers workspace, file and expiry, and is the only authorisation: no cookie, no
  session. It is its own kind of token, so a preview or upload link does not open it.
- A link lives for `MEDIA_SIGNED_URL_TTL_SECONDS` (6 hours), and never less than 2 hours.
- It is always built on `API_PUBLIC_URL`, never `MEDIA_PUBLIC_BASE`. Without public HTTPS the post
  fails with `media_relay_not_public` before TikTok is asked.

### Verifying the domain (by hand, once)

Nothing in this repository can do this. Until it is done, every photo post fails with
`url_ownership_unverified`. TikTok may move these controls; the names are as documented.

1. Make sure `https://api.kinsopa.com/healthz` is reachable and `API_PUBLIC_URL` is exactly
   `https://api.kinsopa.com`.
2. developers.tiktok.com → **Manage apps** → the Kinsopa app → **URL properties**.
3. Add a property of type **Domain**: `api.kinsopa.com`. Prefer this to a URL prefix: a prefix is
   verified with a file under that path, which the API does not serve.
4. TikTok shows a signature string. In the DNS of `kinsopa.com` (Cloudflare → DNS → Records) add a
   **TXT** record with name `api` and that string as its content, unchanged. Leave the existing
   record for `api` as it is. If `api` is a CNAME, DNS does not allow a TXT record beside it: verify
   the domain `kinsopa.com` instead, with the TXT record on `@`. That covers its subdomains.
5. Check it: `dig +short TXT api.kinsopa.com` (or `kinsopa.com`) must print the string.
6. Press **Verify** in TikTok. Do it for the sandbox and the production app if both are used.
7. Publish one JPEG with "Only me" from a test account. In the API log there must be a `GET` on
   `/v1/media/relay/…` answered with `200`, and the post must reach `PUBLISH_COMPLETE`.

Photo publishing is not production-ready until step 7 has worked.

- Up to 35 images. TikTok accepts **WebP or JPEG only** — a PNG is rejected with
  `file_format_check_failed`, so the browser turns a PNG into a JPEG before uploading it.

## 7. Media and limits

- Video: MP4/MOV/WebM, up to 4GB, 1–600 seconds (TikTok enforces the account's own max — read
  it from `creator_info.max_video_post_duration_sec`, often 180 s).
- Caption: 2,200 characters for a video title; a photo post has a 90-character title and a
  4,000-character description. No clickable links.
- Hashtags: TikTok documents no cap; the 20 in the config is a product choice, and tags only
  consume caption length.
- No text-only posts.
- Volume: roughly 15 posts per creator per day across all API clients, and an unaudited app
  may post for at most 5 users in 24 hours.
- Posting endpoints are rate-limited per access token: creator info 20/min, post init 6/min,
  status 30/min. Serialise uploads per account.

## 8. Unaudited vs audited

| | Unaudited | Audited |
| --- | --- | --- |
| Privacy options | `SELF_ONLY` only | all returned options |
| Who sees the post | only the creator | public |
| What Kinsopa shows | a label: "TikTok posts stay private until TikTok approves Kinsopa" | nothing extra |

TikTok's Content Sharing Guidelines put **two** conditions on an unaudited app, and both have to
hold at the moment of posting:

1. the post is `SELF_ONLY` (private), and
2. the TikTok **account itself** is set to private.

TikTok answers either mistake with the same code, `unaudited_client_can_only_post_to_private_accounts`.
Kinsopa tells them apart by what it sent: if the request carried `SELF_ONLY`, the account is the
problem, and the post fails with `tiktok_account_not_private` saying so — not with a request to
choose "Only me", which the user has already done. Nothing in the API can change the account's own
visibility: the person has to do it in the TikTok app, then publish again.

`privacy_level` must also be one of the values `creator_info` returned. A missing or unoffered value
is refused before the init call (`privacy_not_allowed`), and TikTok's own
`privacy_level_option_mismatch` is reported as "choose one of the audiences TikTok offers".
## 9. Kinsopa env

```
TIKTOK_CLIENT_KEY=…
TIKTOK_CLIENT_SECRET=…
```

## 10. Adapter checklist

- [ ] `validate()` — media required, duration from `creator_info`, privacy chosen
- [ ] `publish()` — `creator_info` → init → chunked PUT → poll status
- [ ] `getStatus()` — `publish/status/fetch` by `publish_id`
- [ ] `refreshToken()` — store the rotated refresh token, always
- [ ] `revoke()` — `/v2/oauth/revoke/`
- [ ] force `SELF_ONLY` while unaudited
- [ ] music-usage text rendered in the composer
- [ ] data-deletion callback
- [ ] `live: true` after audit

## 11. How to test

1. In sandbox mode, connect a test account and confirm `SELF_ONLY` is the only privacy option.
2. Publish a 10-second video; watch the status go `PROCESSING_UPLOAD` → `PUBLISH_COMPLETE`.
3. Try a video longer than `max_video_post_duration_sec` — blocked before upload with the
   exact limit.
4. Refresh twice in a row and confirm the second refresh still works (rotating tokens).
5. Publish a 3-photo post from a verified domain.
