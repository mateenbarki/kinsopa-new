# YouTube

Uploads videos to a channel. Video only — no text, image or story posts. Capability config:
`PLATFORM_CAPABILITIES.youtube`.

> Google's OAuth verification, API quotas and upload restrictions change. Verify against the
> current YouTube Data API v3 documentation before shipping.

---

## 1. What you need before starting

- A Google account with a **YouTube channel**.
- A Google Cloud project: <https://console.cloud.google.com>.
- A privacy policy and terms page (already at `/privacy`, `/terms`).
- Patience: Google's OAuth verification and the YouTube API audit take days to weeks.

## 2. Create the credentials

1. Cloud Console → **New project** (`kinsopa-youtube`).
2. **APIs & Services → Library → YouTube Data API v3 → Enable**.
3. **APIs & Services → OAuth consent screen**:
   - User type: **External**
   - App name, support email, developer email, logo
   - Authorized domains: `kinsopa.com`, `api.kinsopa.com`
   - Scopes: `https://www.googleapis.com/auth/youtube.upload`,
     `https://www.googleapis.com/auth/youtube.readonly`
   - While in **Testing**, add test users (up to 100) — only they can authorize.
4. **Credentials → Create credentials → OAuth client ID → Web application**:
   - Authorized redirect URI: `https://api.kinsopa.com/v1/oauth/youtube/callback`
     (+ `http://localhost:8787/…` for development)
   - Copy **Client ID** and **Client secret** into `YOUTUBE_CLIENT_ID` /
     `YOUTUBE_CLIENT_SECRET`.

## 3. OAuth

```
GET https://accounts.google.com/o/oauth2/v2/auth
  ?client_id=<CLIENT_ID>
  &redirect_uri=https://api.kinsopa.com/v1/oauth/youtube/callback
  &response_type=code
  &scope=https://www.googleapis.com/auth/youtube.upload%20https://www.googleapis.com/auth/youtube.readonly
  &access_type=offline
  &prompt=consent
  &state=<single-use state>
  &include_granted_scopes=true
```

`access_type=offline` + `prompt=consent` are required to receive a refresh token.

Exchange:

```
POST https://oauth2.googleapis.com/token
  code, client_id, client_secret, redirect_uri, grant_type=authorization_code
→ { access_token, refresh_token, expires_in: 3600, scope }
```

- Access token: 1 hour.
- Refresh token: long-lived, but Google may revoke it after 6 months of inactivity, and a
  project has a limit on refresh tokens per client — store it and refresh regularly.

Refresh:

```
POST https://oauth2.googleapis.com/token
  client_id, client_secret, grant_type=refresh_token, refresh_token
```

Identify the channel:

```
GET https://www.googleapis.com/youtube/v3/channels?part=snippet,contentDetails&mine=true
→ items[0].id (UC…), items[0].snippet.title, items[0].snippet.thumbnails.default.url
```

`items[0].id` → `external_id`; the title → `display_name`. A Google account with no channel
returns `items: []` — show "Create a YouTube channel first", not an error.

Revoke: `POST https://oauth2.googleapis.com/revoke?token=<refresh_or_access_token>`.

## 4. Publishing — resumable upload

YouTube only accepts bytes, streamed from disk. No signed URL is needed.

```
# 1. start the session
POST https://www.googleapis.com/upload/youtube/v3/videos
  ?uploadType=resumable&part=snippet,status
Authorization: Bearer <token>
X-Upload-Content-Length: <bytes>
X-Upload-Content-Type: video/mp4
{
  "snippet": { "title": "<first line, max 100 chars>",
               "description": "<body + hashtags>",
               "tags": ["…"], "categoryId": "22" },
  "status":  { "privacyStatus": "private|unlisted|public",
               "selfDeclaredMadeForKids": false,
               "madeForKids": false }
}
→ 200 with `Location: <upload session url>`

# 2. PUT the bytes (chunked, e.g. 8MB)
PUT <Location>
Content-Length: <chunk bytes>
Content-Range: bytes 0-8388607/<total>
→ 308 while incomplete, 200/201 when done → { id: "<video-id>" }
```

Store the returned video id. Live link: `https://youtu.be/<video-id>`.

`selfDeclaredMadeForKids` **must** be set explicitly — that is why the composer's platform
options include it. `privacyStatus` must also be explicit; never default silently.

Uploads can take minutes. Keep the resumable session URL (in `post_variants.options` or a
new column) so a restart can resume instead of re-uploading; if the session is gone, mark the
variant `failed` and ask for a re-upload.

## 5. Quota — the real constraint

- Default quota: **10,000 units per day per project**.
- `videos.insert` costs **1,600 units** → about **6 uploads per day for the whole product**.
- `channels.list` costs 1 unit; `videos.list` 1 unit.
- Request a quota increase in the Cloud Console (YouTube API Services → Audit and Quota
  Extension). Until it is granted, either raise `plans.accountLimit` gating or queue uploads
  and tell the user honestly ("YouTube uploads are at today's limit — try tomorrow").

Track usage per day in a small table or in `usage_records` with `kind` extended, and refuse
before spending quota.

## 6. API audit / verification

- **Unverified OAuth app**: only test users can authorize; the consent screen shows a warning.
- **YouTube API Services audit**: without it, videos uploaded through the API are restricted
  to **private** regardless of `privacyStatus`. Google must audit the app before public
  uploads work. Apply from the Cloud Console's YouTube API page.
- Keep the privacy policy and terms public and reachable — Google checks them.

## 7. Media and limits

- MP4/MOV/WebM, up to 128GB and 12 hours (verified accounts; unverified are capped at 15
  minutes).
- Title ≤ 100 characters (derive from the first line of the body, truncate with an ellipsis).
- Description ≤ 5,000 characters.
- Thumbnails: `thumbnails.set` costs 50 units — optional, add later.

## 8. Kinsopa env

```
YOUTUBE_CLIENT_ID=…
YOUTUBE_CLIENT_SECRET=…
```

## 9. Adapter checklist

- [ ] `validate()` — video required, duration, size, title length, visibility + made-for-kids
      chosen
- [ ] `publish()` — resumable upload, chunked, resumable on restart
- [ ] `refreshToken()` — `grant_type=refresh_token`, store the rotated access token
- [ ] `revoke()` — Google revoke endpoint
- [ ] quota guard (1,600 units per upload)
- [ ] `remote_url` = `https://youtu.be/<id>`
- [ ] `live: true` only after the audit approves public uploads

## 10. How to test

1. In Testing mode, authorize your own channel.
2. Upload a 30-second clip with `private`, then with `unlisted`; confirm the video appears in
   YouTube Studio with the right title and description.
3. Kill the API during the upload; confirm the resume path or a clean failure with the
   re-upload message.
4. Upload 7 videos in one day and confirm the quota guard refuses the 7th with a clear
   message instead of a Google 403.
