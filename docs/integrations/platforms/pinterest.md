# Pinterest

Creates **Pins** on a board. Every Pin needs an image or a video and a board — there are no
text-only Pins. Capability config: `PLATFORM_CAPABILITIES.pinterest`.

> Pinterest's v5 API and its access tiers change. Verify scopes and limits against the
> current Pinterest developer docs before shipping.

---

## 1. What you need before starting

- A Pinterest **business** account with at least one board.
- A Pinterest developer account: <https://developers.pinterest.com>.
- Standard access (trial access is instant but Pins are visible only to their creator).

## 2. Create the app

1. developers.pinterest.com → **My apps** → **Create app**.
2. Name, description, website URL, privacy policy URL, terms URL.
3. **Access tier**: start on **Trial access** (immediate). Apply for **Standard access** when
   you are ready for public Pins; it needs a description of your use case and a review.
4. Copy **App ID** and **App secret** into `PINTEREST_CLIENT_ID` /
   `PINTEREST_CLIENT_SECRET`.
5. Add the redirect URI:
   `https://api.kinsopa.com/v1/oauth/pinterest/callback` (+ localhost).
6. Request scopes: `boards:read`, `pins:read`, `pins:write`.

## 3. OAuth

```
GET https://www.pinterest.com/oauth/
  ?client_id=<APP_ID>
  &redirect_uri=https://api.kinsopa.com/v1/oauth/pinterest/callback
  &response_type=code
  &scope=boards:read,pins:read,pins:write
  &state=<single-use state>
```

Exchange — note the **Basic auth header**, not body credentials:

```
POST https://api.pinterest.com/v5/oauth/token
Authorization: Basic base64(<APP_ID>:<APP_SECRET>)
Content-Type: application/x-www-form-urlencoded

grant_type=authorization_code&code=<code>&redirect_uri=<exact uri>
→ { access_token, token_type, expires_in: 2592000,
    refresh_token, refresh_token_expires_in: 5184000, scope }
```

- Access token: 30 days. Refresh token: 60 days.
- Refresh: same endpoint with `grant_type=refresh_token&refresh_token=…` and the same Basic
  auth. The refresh token can rotate — store whatever comes back.

Identify the user and boards:

```
GET https://api.pinterest.com/v5/user_account          → { username, profile_image, … }
GET https://api.pinterest.com/v5/boards?page_size=100  → { items: [{ id, name }] }
```

`username` → `social_accounts.external_id` and `display_name`. Store the board list in
`social_accounts.metadata` so the composer can offer a board picker without another call; the
user must choose a board per post (`options.boardId`), and there is no default.

## 4. Publishing a Pin

```
POST https://api.pinterest.com/v5/pins
{
  "board_id": "<board id>",
  "title": "<short title, ≤100 chars>",
  "description": "<body + hashtags>",
  "link": "<linkUrl>",
  "alt_text": "<altText>",
  "media_source": {
    "source_type": "image_url",
    "url": "https://api.kinsopa.com/v1/media/…?exp=…&sig=…"
  }
}
→ { id, created_at, … }
```

`media_source` options:

| source_type | When |
| --- | --- |
| `image_url` | Recommended — a signed URL from the media relay |
| `image_base64` | Small images, if the URL fetch fails |
| `video_id` | After registering and uploading a video |

Video: register the upload, `PUT` the file, then create the Pin with
`{"source_type": "video_id", "video_id": "<id>"}` and poll the media status until processed.

Live link: `https://www.pinterest.com/pin/<id>/` — store it as `remote_url`.

## 5. Media and limits

- Image: JPEG/PNG/WebP up to 20MB. Aspect ratio 2:3 is the native shape; the config accepts
  0.5–1.0 (width:height), i.e. from square to tall.
- Video: MP4/MOV up to 2GB, 4 seconds–15 minutes.
- Description: 500 characters, 5 hashtags. Title ≤ 100 characters.
- Text-only is not supported; a board is mandatory.
- **Trial access**: created Pins are visible only to their creator. Label this in the UI —
  never let a user believe a Pin is public when it is not.

## 6. Kinsopa env

```
PINTEREST_CLIENT_ID=…
PINTEREST_CLIENT_SECRET=…
```

## 7. Adapter checklist

- [ ] `validate()` — media required, board chosen, aspect, description length
- [ ] `publish()` — `image_url` / `video_id`, title, link, alt text
- [ ] `getStatus()` — only for video processing
- [ ] `refreshToken()` — Basic auth refresh, store a rotated refresh token
- [ ] `revoke()` — no endpoint; dropping the token is enough
- [ ] trial-access label in the UI and in the capability `approvalRequirement`
- [ ] `live: true` after standard access (or intentionally with trial access and the label)

## 8. How to test

1. Connect a business account; confirm boards load and one must be selected.
2. Publish an image Pin with a link and alt text; confirm it appears on the board.
3. Publish a video Pin; confirm it goes through processing.
4. On trial access, confirm the UI says the Pin is only visible to the creator.
5. Refresh the token after 30 days (or force the expiry) and publish again.
