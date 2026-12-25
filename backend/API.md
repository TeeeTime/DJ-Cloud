# DJ Cloud Backend API

Endpoints implemented so far: user auth (login/registration/persistent sessions/logout/password
change), track upload/listing/editing, artist and genre search and management, and playlists
(creation, editing, deletion, track membership, and subscriptions). Base URL for local dev:
`http://localhost:8080`.

**CORS**: only one origin is allowed to call this API from a browser, `http://localhost:3000` by
default (Next.js's default `next dev` port) — configurable via the `FRONTEND_ORIGIN` env var if the
frontend runs somewhere else. A request from any other origin is rejected before it reaches a
controller. If the frontend instead proxies API calls through its own server (e.g. Next.js API routes/
rewrites) rather than calling this API directly from the browser, CORS doesn't come into play at all.

## Auth

Protected endpoints require a JWT in the `Authorization` header:

```
Authorization: Bearer <token>
```

Tokens are issued by `/api/auth/login` and are valid for **7 days**. Store the token (e.g.
`localStorage`) and attach it to every request to a non-public endpoint.

Three roles exist:

| role     | can do                                                                 |
|----------|--------------------------------------------------------------------------|
| `USER`   | everything public, plus the account-management endpoints (`/me`, `/logout`, `/change-password`), plus viewing and subscribing/unsubscribing to any playlist |
| `EDITOR` | everything `USER` can, plus create/edit/delete tracks and artists, plus creating playlists and adding/removing tracks on any playlist they're allowed to edit (see `GET /api/playlists/{id}` below) |
| `ADMIN`  | everything `EDITOR` can, plus generate registration codes and reanalyze all tracks |

Every playlist is viewable and subscribable by any authenticated user, regardless of its
public/private flag — the flag no longer gates *visibility*, only whether a non-owner `EDITOR`/`ADMIN`
can add/remove tracks (see `canEditTracks` under `GET /api/playlists/{id}` below). Track-edit rights
still depend on ownership, role, and that flag; there's no admin override: an `ADMIN` who doesn't own a
private playlist still can't add/remove its tracks, same as anyone else. Renaming, changing the
public/private flag, or deleting a playlist is restricted to its owner alone — even an `ADMIN` can't
do it for someone else's playlist. See the playlist endpoints below.

Accounts are invite-only: there is no open signup, only `POST /api/auth/register` with a valid,
admin-issued, one-time registration code. The role an account gets is fixed on the code at the moment
an admin generates it (a `USER` code always creates a `USER`, an `EDITOR` code always creates an
`EDITOR`, etc.) — the registrant has no say in their own role.

**Logging out or changing password invalidates every token previously issued to that account, on every
device**, not just the current one (there's no per-device session concept). After either action, the
frontend must discard the stored token and send the user back to login.

### Error responses

Errors use Spring Boot's default shape:

```json
{
  "timestamp": "2026-08-26T08:16:50.780Z",
  "status": 400,
  "error": "Bad Request",
  "message": "Invalid or already used registration code",
  "path": "/api/auth/register"
}
```

`message` is sometimes generic (e.g. `403` returns `"Forbidden"`, an invalid/expired/logged-out token
on a protected route returns `401` with `"No message available"`) — don't rely on exact wording, use
`status` to branch behavior.

---

## `POST /api/auth/login`

**Public.** Exchange username/password for a JWT.

Request:
```json
{ "username": "tom", "password": "password123" }
```

Response `200`:
```json
{ "token": "eyJhbGciOi...", "username": "tom", "role": "USER" }
```

`401` with `"Invalid username or password"` on bad credentials (username and password failures are not
distinguished, by design).

`429` `"Too many attempts — try again later"` if too many requests come from the same IP within the
configured window (default 10 per 60s — see `RateLimitingFilter`).

---

## `POST /api/auth/refresh`

**Requires a valid JWT.** Exchanges the current token for a new one with a renewed 7-day expiry. This is
the "stay logged in" endpoint — call it periodically (e.g. on app load, or shortly before the stored
token's expiry) so the user never has to re-enter credentials while actively using the app.

Request: no body, just the `Authorization: Bearer <token>` header.

Response `200`: same shape as login —
```json
{ "token": "eyJhbGciOi...", "username": "tom", "role": "USER" }
```

`401` if the token is missing, malformed, expired, belongs to a since-deleted user, or was invalidated
by a logout/password change.

---

## `GET /api/auth/me`

**Requires a valid JWT.** Returns who the caller is, e.g. to restore UI state on page load without
decoding the JWT client-side.

Response `200`:
```json
{ "id": 1, "username": "tom", "role": "USER" }
```

---

## `GET /api/auth/media-token`

**Requires a valid JWT.** Issues a short-lived (2 minutes by default — `app.media-token.expiration`),
single-purpose token for `GET /api/tracks/{id}/audio` and `/cover`, which is the only place it's ever
accepted. It cannot be used as a normal session token on any other endpoint, even before it expires.

This exists because a browser `<audio>`/`<img>` element can't set an `Authorization` header, so the
frontend fetches one of these and appends it as `?token=...` to the audio/cover URL instead. The
frontend should refresh it well before its `expiresAt`, the same way it refreshes the main session token
via `POST /api/auth/refresh`.

Response `200`:
```json
{ "token": "eyJhbGciOi...", "expiresAt": "2026-09-18T12:02:00Z" }
```

---

## `POST /api/auth/logout`

**Requires a valid JWT.** Invalidates every token previously issued to the caller's account — including
the one used to call this endpoint, and any others (all devices). There is nothing to send in the
request body.

Response: `204 No Content`.

---

## `POST /api/auth/change-password`

**Requires a valid JWT.** Changes the caller's own password. Also logs the account out everywhere (see
above) — the frontend should redirect to login after a successful call, on this device too.

Request:
```json
{ "currentPassword": "password123", "newPassword": "newpassword456" }
```

`newPassword` must be 8–100 chars.

Response: `204 No Content`.

Errors:
- `401` `"Current password is incorrect"`.

---

## `POST /api/auth/me/recently-added-seen`

**Requires a valid JWT.** Marks the caller's "recently added" list as seen as of now — every track
currently `isNew` in `GET /api/tracks/recent` stops being `isNew` after this call (until newer tracks are
added).

Response: `204 No Content`.

---

## `POST /api/auth/register`

**Public**, but requires a valid, unused, admin-issued registration code — self-serve signup does not
exist by design (invite-only).

Request:
```json
{ "username": "tom", "password": "password123", "registrationCode": "HT3U9OFecFju2I7lcdmOJBSkUTpvqj6K" }
```

Validation: `username` 3–50 chars, `password` 8–100 chars, all fields required.

Response `201`: empty body. The account is created with whatever role the code was generated for (see
below) — call `/api/auth/login` next to get a token.

Errors:
- `400` `"Invalid or already used registration code"` — code doesn't exist or was already consumed.
- `409` `"Username is already taken"`.
- `429` `"Too many attempts — try again later"` — same per-IP limiter as `/api/auth/login`.

---

## `POST /api/auth/registration-codes`

**Requires a JWT with role `ADMIN`.** Generates a one-time-use registration code for a specific role —
this is how new accounts get invited, likely only relevant for an admin-facing screen if one gets built.

Request:
```json
{ "role": "EDITOR" }
```
`role` is one of `USER`, `EDITOR`, `ADMIN` — whatever role is requested is the role the resulting account
will have once the code is redeemed.

Response `200`:
```json
{ "code": "HT3U9OFecFju2I7lcdmOJBSkUTpvqj6K", "role": "EDITOR" }
```

`403` if the caller is authenticated but not an admin, `401` if not authenticated at all.

---

## `GET /api/tracks`

**Public.** Backend-driven, searchable, sortable, paginated track listing — search, sort, and paging
all apply together against the whole library, not just whatever page happens to be loaded.

Query params (all optional):

| param                | default | notes                                                                                          |
|-----------------------|---------|--------------------------------------------------------------------------------------------------|
| `page`                | `0`     | zero-indexed                                                                                      |
| `size`                | `30`    | page size                                                                                          |
| `sortBy`              | `title` | one of `title`, `artist`, `bpm`, `addedAt`, `dateAdded`, `durationSeconds`, `key`, `fileFormat`, `position`. `400` on an unknown value. |
| `direction`           | `asc`   | `asc` or `desc` (case-insensitive). `400` on an unknown value.                                    |
| `query`               | —       | case-insensitive substring match against title, artist name, **or** genre name. Blank/missing means no filter. |
| `excludePlaylistId`   | —       | when set, tracks already in that playlist are omitted — used by the playlist "add tracks" search bar. |
| `minBpm` / `maxBpm`   | —       | inclusive BPM range filter. Either can be given alone.                                            |
| `minDurationSeconds` / `maxDurationSeconds` | — | inclusive track-length range filter, in seconds. Either can be given alone. |
| `genres`              | —       | comma-separated list of genre names; matches a track tagged with **any** of them, case-insensitive. |

`sortBy=artist` sorts by each track's alphabetically-first artist name (a track can have several);
tracks with no artists sort last regardless of `direction`.

`sortBy=position` is a playlist's manual/drag-reordered track order (see `PUT
/api/playlists/{id}/tracks/{trackId}/position` below) — it only means something scoped to one
playlist, so it's `400` here on the unscoped main library (there's no `scopeToPlaylistId` param on
this endpoint). Use it via `GET /api/playlists/{id}/tracks` instead.

Response `200`:
```json
{
  "content": [
    {
      "id": 1,
      "title": "Song Name",
      "durationSeconds": 214,
      "key": "8A",
      "bpm": 128,
      "fileFormat": "mp3",
      "sizeBytes": 8421376,
      "dateAdded": "2026-08-28",
      "addedAt": "2026-08-28T23:11:12.605Z",
      "status": "READY",
      "artists": ["Artist One", "Artist Two"],
      "genres": ["Tech House", "Deep House"],
      "coverVersion": 0
    }
  ],
  "page": 0,
  "size": 30,
  "totalElements": 1,
  "totalPages": 1,
  "hasNext": false
}
```

`status` is one of: `QUEUED`, `PROCESSING`, `READY`, `FAILED`. A track is only ever visible via this API
once it's fully registered — there is no "uploading" state exposed; see `POST /api/tracks` below.

`artists` is just a flat list of artist names (not ids), for display. To edit a track's artist
associations use the ids returned by the artist endpoints below, not names — see `PUT /api/tracks/{id}`.

`genres` is the same idea, for a track's up to 3 genres — a flat list of genre names, edited via
`genreIds` using the ids returned by the genre endpoints below — see `PUT /api/tracks/{id}`.

`coverVersion` changes (to a larger number) every time the track's cover art is replaced or removed via
`PUT`/`DELETE /api/tracks/{id}/cover`; `0` means it was never changed since upload. Pass it as `?v=` to
`GET /api/tracks/{id}/cover` so the image can be cached — see there.

---

## `GET /api/tracks/{id}`

**Public.** Fetch a single track.

Response `200`: same shape as one `content` entry above. `404` if no track has that id.

---

## `GET /api/tracks/batch`

**Public.** Current state of several tracks at once — meant for re-checking just the tracks that are still
`QUEUED`/`PROCESSING` instead of re-fetching a whole listing.

Query params:

| param | notes                                                        |
|-------|---------------------------------------------------------------|
| `ids` | required, comma-separated track ids (at most 200)            |

Response `200`: a JSON array of track objects, same shape as one `content` entry of `GET /api/tracks`,
in no particular order. Ids that don't exist (e.g. deleted in the meantime) are left out, not an error.

`400` if `ids` is missing or has more than 200 entries.

---

## `GET /api/tracks/recent`

**Requires a JWT** (any role) — unlike the rest of `GET /api/tracks/**`, this isn't public, since it's
personalized to the caller (see `isNew` below). Most-recently-added tracks first.

Query params:

| param   | default | notes                     |
|---------|---------|----------------------------|
| `limit` | `20`    | max results                |

Response `200`:
```json
{
  "tracks": [
    {
      "id": 1,
      "title": "Song Name",
      "artists": ["Artist One"],
      "addedAt": "2026-08-29T14:03:11.123Z",
      "isNew": true,
      "status": "READY",
      "coverVersion": 0
    }
  ],
  "newCount": 12
}
```
`addedAt` is the exact moment the track was added (unlike `dateAdded` elsewhere, which is day-only).
`isNew` is `true` if `addedAt` is after the caller's last call to `POST /api/auth/me/recently-added-seen`
(or always `true` if they've never called it) — see that endpoint below.

`status` is the same `TrackStatus` enum as `GET /api/tracks` (`QUEUED`, `PROCESSING`, `READY`, `FAILED`) —
a recently-added track can be any of these, since it may still be going through analysis.

`coverVersion` is the same as in `GET /api/tracks`.

`newCount` is the *total* number of new tracks, independent of `limit` — it can exceed `tracks.length` when
there are more new tracks than fit in the response; every entry in `tracks` is still guaranteed to be one
of the most-recently-added tracks overall, so `isNew` stays correct even when `tracks` doesn't contain all
of them.

---

## `GET /api/tracks/{id}/audio`

**Requires a valid JWT** (any role) — like `/download` below, streaming full audio is more sensitive than
browsing metadata, so this isn't public. Since an `<audio>` element can't set an `Authorization` header,
this endpoint additionally accepts a short-lived **media token** (see `GET /api/auth/media-token` above)
as a `?token=...` query parameter, as an alternative to the header.

Streams the track's generated streaming preview — **never the original upload**. The preview is a
lower-bitrate MP3 transcode produced by the analysis pipeline (see `POST /api/tracks` below) — it's the
**entire track**, not a short clip, just at reduced quality; it only exists once analysis has finished
successfully (`status == READY`).

Supports HTTP range requests (`Range: bytes=...`), so a `<audio>`/`<video>` element can seek without
downloading the whole file first.

Response `206` (always partial content, even without a `Range` header — the first response is capped to
a ~1MB chunk so the client naturally follows up with further range requests): the raw audio bytes,
`Content-Type` always `audio/mpeg` (previews are always MP3, regardless of the original's `fileFormat`).

`401` if neither a valid `Authorization` header nor a valid, unexpired media token query param is present.

`404` `"No preview available for this track yet"` if the track doesn't exist, or has no preview yet —
this includes a `QUEUED`, `PROCESSING`, or `FAILED` track that has never been analyzed successfully. (A
track re-queued on startup keeps its previous preview until the new one replaces it, so this may still
respond for it — but clients should only play `READY` tracks.) There is no fallback to the original file.

---

## `GET /api/tracks/{id}/reactivity`

**Requires a valid JWT** (any role) in the `Authorization` header — it's derived from the audio, so it
isn't public like track metadata. (No media-token support: it's fetched by script, not by an `<audio>`
or `<img>` element.)

The track's pre-computed **ambient-mode bass reactivity**: a sustained bass level over time plus the
detected kicks/bass hits, computed from the streaming preview by the analysis pipeline (step
`REACTIVITY_ANALYSIS`). Tracks analysed before this existed get it from a backfill on server startup.

Response `200`, `Content-Type: application/octet-stream`, `Cache-Control: no-cache, private` (it's
replaced on every re-analysis). Binary, big-endian:

| Bytes | Field |
|---|---|
| 4 | magic `DJBR` |
| 1 | format version, currently `1` |
| 1 | sustained values per second (currently `50`) |
| 4 | `n`: number of sustained values (unsigned) |
| 4 | `k`: number of kicks (unsigned) |
| `n` | sustained bass level per frame, `0..255` (`255` = the track's loud bass sections, the scale spans 30 dB below that) |
| `k` × 5 | per kick, ascending by time: 4-byte time in **ms** from track start, 1-byte strength `0..255` (relative to the track's typical kick) |

Times refer to the preview served by `GET /{id}/audio`, so they line up with its `currentTime`.

`401` without a valid `Authorization` header.

`404` `"No reactivity data for this track"` if the track has none: not analysed yet, or this optional
analysis failed (that never fails the track itself, which stays `READY`). Also `404` if the track
doesn't exist.

---

## `GET /api/tracks/queue`

**Public.** Live snapshot of the analysis queue, for showing per-track progress in a frontend (poll this
endpoint on an interval — there's no push/WebSocket variant).

Response `200`:
```json
{
  "queued": [{ "trackId": 5, "title": "Song A" }, { "trackId": 6, "title": "Song B" }],
  "processing": { "trackId": 4, "title": "Song C", "step": "BPM_ANALYSIS" }
}
```
`queued` is every track waiting its turn, in the order they'll be processed. `processing` is `null`
when the worker is idle; otherwise the track currently being analyzed and which step is running, in
pipeline order: `VALIDATION`, `REMUX`, `PREVIEW_GENERATION`, `BPM_ANALYSIS`, `KEY_ANALYSIS`, or
`REACTIVITY_ANALYSIS`. A startup backfill of bass reactivity for older tracks also shows up here, running
only `REACTIVITY_ANALYSIS` (see `GET /api/tracks/{id}/reactivity`). Tracks are always processed one at a
time, in the order they were queued. `title` is
included on every entry so every client can render the same track names, regardless of who uploaded them.

---

## `GET /api/tracks/{id}/cover`

**Requires a valid JWT** (any role), same as `/audio` above — including accepting a media token as
`?token=...` in place of the `Authorization` header, since `<img>` tags can't set one either.

Reads the embedded cover art straight out of the track's audio file (ID3 `APIC`/similar tag) and streams
it back as a 1:1 square (non-square images are center-cropped). There's no separate cover storage.
There's no fallback image; a frontend should show its own placeholder on `404`.

Query params (both optional):

| param  | notes                                                                                              |
|--------|------------------------------------------------------------------------------------------------------|
| `size` | one of `64`, `128`, `512`. Center-crops to a 1:1 square and downscales to fit within `size`×`size` (never upscaled), re-encoded as JPEG. Images already square and that small, or in a format the server can't decode, are returned as-is. Resized results are cached in server memory. `400` on any other value. |
| `v`    | the track's `coverVersion` (see `GET /api/tracks`). Makes the response cacheable for good: `Cache-Control: private, max-age=31536000, immutable`. A changed cover gets a new version, so clients just request the new URL. |

Without `v` the response is `Cache-Control: private, no-cache`, and without `size` the original bytes are
re-read from the file on every call.

Response `200`: the image bytes, `Content-Type` `image/jpeg` when resized, otherwise taken from the tag
itself (typically `image/jpeg` or `image/png`).

`401` if neither a valid `Authorization` header nor a valid, unexpired media token query param is present.

`404` if the track doesn't exist, has no file on disk, or the file has no embedded artwork. When `v` is
given, a "no artwork" `404` is cacheable for a day (`private, max-age=86400`).

---

## `GET /api/tracks/{id}/download`

**Requires a valid JWT** (any role) — unlike the rest of `GET /api/tracks/**`, this isn't public,
since actually downloading audio bytes is more sensitive than browsing metadata. Downloads the
**original uploaded file** (never the streaming preview — contrast with `GET /{id}/audio` above).

Response `200`: the raw audio bytes. `Content-Type` is based on `fileFormat`: `audio/mpeg` (mp3),
`audio/wav` (wav), `audio/flac` (flac), `audio/aiff` (aiff/aif), `audio/mp4` (m4a), `audio/ogg`
(ogg) — a `READY` track's `fileFormat` is always mp3 or wav (see `POST /api/tracks`'s pipeline
description below for why), but a track that failed validation/remux keeps its original,
possibly-non-mp3/wav file and format, and remains downloadable. `Content-Disposition:
attachment; filename="..."` gives the file a
human-readable name — `"{Title} - {Artist(s)}.{ext}"` — sanitized for both Windows and macOS
filesystems (illegal characters replaced, trailing dots/spaces stripped, reserved device names like
`CON` suffixed), instead of the internal UUID name it's stored under on disk. The downloaded file's
own tags also carry the track's numeric `id` (in a custom field, `FieldKey.CUSTOM1`) — a local sync
client can read this back to identify which track a file is without relying on its filename.

`404` if the track doesn't exist or has no audio file on disk. `401` if not authenticated.

---

## `POST /api/tracks`

**Requires a JWT with role `EDITOR` or `ADMIN`.** Uploads a track's audio file. This is the only way a
`Track` row gets created — there's no JSON create endpoint. Nothing is registered until the file has been
fully saved to disk *and* its metadata has been read; a failed/rejected upload never leaves a row behind
or an orphaned file on disk.

Request: `multipart/form-data` with a single part named `file` — an `.mp3`, `.wav`, `.flac`, `.aiff`,
`.aif`, `.m4a`, or `.ogg` file (checked by extension; max 200MB). Optional query param
`confirmDuplicate` (default `false`) — see "Duplicate detection" below.

Behavior:
- `title` comes from the file's ID3/tag data if present; otherwise falls back to the uploaded filename
  minus its extension (and minus any folder path a client sent along with it).
- `artists` comes from the file's artist tag(s) if present, split into separate artists on `,`, `;`, ` & `,
  and `feat.`/`ft.`/`featuring`/`vs.` (not `/`, so e.g. "AC/DC" stays whole); each is matched to an existing
  artist case-insensitively or created. A tag that exactly matches an existing artist (and contains no `,`/`;`)
  is kept whole, so e.g. an existing "Simon & Garfunkel" isn't split; otherwise the track is created with zero artists — there's no fake "Unknown Artist" placeholder.
- `genres` comes from the file's genre tag if present (up to 3, split on `;`/`/`/`,` and deduped
  case-insensitively; each name is found or created); otherwise the track is created with zero genres.
- `durationSeconds` is always read from the actual audio data, not a placeholder — this works even for a
  file with no tags at all.
- `bpm` (`0`) and `key` (`null`) are placeholders until analysis finishes — see below.
- `status` starts at `QUEUED`.
- `fileFormat` is initially the uploaded file's own extension (`mp3`/`wav`/`flac`/`aiff`/`aif`/`m4a`/
  `ogg`), then updated to reflect the remux step's output once analysis reaches that point (see
  below) — always `mp3` or `wav` from then on, since every other accepted format is re-encoded to
  wav during remux.
- `sizeBytes` is the stored audio file's size in bytes — lets clients (e.g. the desktop sync client)
  estimate required disk space before downloading; updated after the remux step, same as `fileFormat`.
- The track's own numeric `id` is embedded into the stored file's tags right after the row is saved
  (see `GET /{id}/download` above) — best-effort; a failure here doesn't fail the upload and is
  self-healed on the next server restart. It's re-embedded again once the remux step runs, since
  remuxing strips it along with everything else.
- `dateAdded` is today's date (server-side, `yyyy-MM-dd`) — the day the track was uploaded. Not
  settable by the client and not part of `PUT /api/tracks/{id}`'s editable fields.
- `addedAt` is the exact upload instant (server-side) — same purpose as `dateAdded` but precise to the
  moment, for correct ordering when multiple tracks are added the same day. Also not settable by the
  client and not part of `PUT /api/tracks/{id}`'s editable fields.

The upload response returns immediately with `status: QUEUED`; the track is then picked up asynchronously
(one track at a time, in upload order) for a five-step analysis pipeline: first the file is validated for
integrity (a full ffmpeg decode pass, not just a header check), then it's remuxed — its container/tags are
rebuilt from scratch, stripping anything a DJ tool may have embedded (hotcues, Traktor's "NITR" chunk,
Serato marker frames, etc.), re-encoded losslessly to WAV if it wasn't already mp3/wav (preserving the
source's native sample rate and bit depth), and re-validated before it replaces the uploaded file — then a
streaming preview is generated from the cleaned file, then BPM is detected, then musical key is detected,
then the ambient-mode bass reactivity is computed from the preview (see `GET /{id}/reactivity`).
`status` moves to `PROCESSING` once its turn comes, then to `READY` (with real `bpm`/`key` values, and a
preview now servable via `GET /{id}/audio`) if all steps succeed, or `FAILED` if any one of them
fails — except the bass reactivity step, which is optional: if it fails the track still becomes `READY`,
just without reactivity data. Nothing further happens to a `FAILED` track on its own; retry it with
`POST /api/tracks/{id}/reanalyze` below (or wait for the next server restart, which does this
automatically for every `FAILED` track). A track that fails validation or remuxing keeps its original
uploaded file untouched (it's never partially overwritten).

**On every server startup, every track still `FAILED`** (not `READY`/`QUEUED`/`PROCESSING` ones) **is set
back to `QUEUED` and put through this pipeline again**, in id order. A re-analysis — whether triggered this
way or via `POST /api/tracks/{id}/reanalyze` — keeps title/artists/genres (re-embedded from the DB) and
the cover (carried over from the current file, center-cropped to a 1:1 square if it wasn't already,
bumping `coverVersion` when cropped). On upload and on the automatic startup retry, any existing
`bpm`/`key` (e.g. from the file's tags) is kept and detection only runs for whichever of the two is unset;
`POST /api/tracks/{id}/reanalyze` instead always re-detects both and overwrites them (see there). A previously `READY` track that
now fails a step becomes `FAILED`. Poll `GET /api/tracks/queue` for live progress, including which of the
steps (`VALIDATION`, `REMUX`, `PREVIEW_GENERATION`, `BPM_ANALYSIS`, `KEY_ANALYSIS`,
`REACTIVITY_ANALYSIS`) is currently running.

Response `201`: the created track, same shape as `GET /api/tracks/{id}`.

**Duplicate detection**: unless `confirmDuplicate=true` is passed, the upload is checked against the
existing library two ways, in order:
1. **Exact file match** — SHA-256 of the uploaded bytes matches an existing track's stored file.
2. **Probable match** — same `title` (case-insensitive) and any of the same resolved artists as an
   existing track. Only checked when the file has an artist tag.

Either match returns `409` instead of creating a row, with body:
```json
{ "reason": "EXACT_FILE" | "TITLE_AND_ARTIST", "existingTrack": { /* same shape as GET /api/tracks/{id} */ } }
```
Re-submit the same request with `confirmDuplicate=true` to upload anyway — this skips both checks.

Errors — on every one of these, no `Track` row is created and no file is left on disk:
- `400` `"Uploaded file is empty"`.
- `400` `"Unsupported file type — only .mp3, .wav, .flac, .aiff, .aif, .m4a and .ogg are accepted"`.
- `400` `"Uploaded file could not be read as audio"` — right extension, but the content isn't valid/
  parsable audio (this is a quick tag-level read at upload time; a deeper full-decode integrity
  check runs asynchronously as the pipeline's `VALIDATION` step — a file that passes this check but
  fails that one ends up `FAILED`, not rejected here).
- `409` — see "Duplicate detection" above.
- `413` if the file exceeds the 200MB request-size limit.
- `500` `"Track could not be saved"` — an error after the file was already written (e.g. a DB error); the
  file is cleaned up before this is returned.

---

## `PUT /api/tracks/{id}`

**Requires a JWT with role `EDITOR` or `ADMIN`.** Edits a track's metadata, artist tagging, and genre
tagging. This never creates a track or replaces its file — see `POST /api/tracks` for that — but it does
write `title`, `key`, `bpm`, and the artist and genre lists back into the original audio file's own tags
(if a file exists on disk for the track), so the file and the database never drift apart.

Request — replaces the full set of editable fields (not a partial patch):
```json
{
  "title": "Song Name",
  "durationSeconds": 214,
  "key": "8A",
  "bpm": 128,
  "fileFormat": "mp3",
  "status": "READY",
  "artistIds": [1, 2],
  "genreIds": [1, 2]
}
```
`artistIds` replaces the track's artist associations wholesale — resolve/create artists via the artist
endpoints first, then reference them by id here. An empty array clears all artist tags (and the file's
artist tag).

`genreIds` works the same way for genres, via the genre endpoints below — **at most 3 ids**.

Response `200`: the updated track, same shape as `GET /api/tracks/{id}`.

Errors:
- `404` if the track doesn't exist.
- `400` `"Unknown artist id: <id>"` if any id in `artistIds` doesn't exist.
- `400` `"Unknown genre id: <id>"` if any id in `genreIds` doesn't exist.
- `400` if `genreIds` has more than 3 entries.
- `500` `"Could not update audio file metadata"` if the track has a file on disk but writing the tags
  back to it fails — the whole update is rejected in this case, so the database and the file never end
  up disagreeing.

Note: `status` here is set exactly as sent — it is **not** validated against the analysis pipeline's own
state machine (`QUEUED → PROCESSING → READY/FAILED`, see `POST /api/tracks`). Setting it manually (e.g.
back to `QUEUED`) does not actually re-enqueue the track for analysis.

---

## `PUT /api/tracks/{id}/cover`

**Requires a JWT with role `EDITOR` or `ADMIN`.** Replaces the track's embedded cover art. There's no
separate cover storage (see `GET /{id}/cover` above) — non-square uploads are center-cropped to a 1:1
square first and then written straight into the original audio file's artwork tag, replacing whatever was
embedded before.

Request: `multipart/form-data` with a single part named `file` — a `.jpg`/`.jpeg` or `.png` image
(checked by `Content-Type`; max 200MB, same global limit as track uploads).

Response `200`: the track's new `coverVersion` (see `GET /api/tracks`):
```json
{ "coverVersion": 1763481600000 }
```

Errors:
- `404` if the track doesn't exist, or has no audio file on disk.
- `400` `"Uploaded cover image is empty"`.
- `400` `"Unsupported image type — only .jpg/.jpeg and .png are accepted"`.
- `500` `"Could not update audio file metadata"` if writing the artwork into the file fails.

---

## `DELETE /api/tracks/{id}/cover`

**Requires a JWT with role `EDITOR` or `ADMIN`.** Clears the track's embedded cover art entirely,
rather than replacing it — same underlying tag write as `PUT /{id}/cover` above, just deleting the
artwork field instead of setting a new one. Idempotent: a track with no cover art already is
unaffected, no error.

Response `200`: the track's new `coverVersion`, same shape as `PUT /{id}/cover` above. (Bumped even if
there was no cover to remove.)

Errors:
- `404` if the track doesn't exist, or has no audio file on disk.
- `500` `"Could not update audio file metadata"` if clearing the artwork fails.

---

## `DELETE /api/tracks/{id}`

**Requires a JWT with role `EDITOR` or `ADMIN`.** Also deletes the track's audio file from disk, and its
generated preview file if one exists.
Response: `204 No Content`, or `404` if the track doesn't exist.

---

## `POST /api/tracks/reanalyze`

**Requires a JWT with role `ADMIN`.** Queues every track in the library (in id order) through the
full analysis pipeline — same pipeline and BPM/key re-detection & overwriting behavior as
`POST /api/tracks/{id}/reanalyze` above. Tracks already queued or actively running a full analysis
are skipped so duplicate jobs are not enqueued.

Response `200`:
```json
{ "queuedCount": 42 }
```

Errors:
- `401` if not authenticated.
- `403` if the caller is authenticated but not an `ADMIN`.

---

## `POST /api/tracks/{id}/reanalyze`

**Requires a JWT with role `EDITOR` or `ADMIN`.** Puts one track back through the full analysis pipeline
on demand — sets its `status` to `QUEUED` and enqueues it, same as a fresh upload (see `POST /api/tracks`
above for what the pipeline does and what survives a re-analysis). Works regardless of the track's current
status, not just `FAILED` — also useful to recover a track stuck `PROCESSING`/`QUEUED` from before a
server crash, or to simply force a clean re-check of an already-`READY` track.

**BPM and key are always detected again and overwritten**, including values that came from the file's tags,
an earlier analysis, or a manual edit. If detection fails for one of them, the track keeps its previous
value for it (and only becomes `FAILED` if it had none). The re-detect request is held in memory: if the
server restarts before the track is processed, the startup retry re-queues it without re-detection.

Response: `204 No Content`, or `404` if the track doesn't exist.

---

## `POST /api/tracks/reanalyze`

**Requires a JWT with role `ADMIN`.** Queues every track in the library (in id order) through the
full analysis pipeline — same pipeline and BPM/key re-detection & overwriting behavior as
`POST /api/tracks/{id}/reanalyze` above. Tracks already queued or actively running a full analysis
are skipped so duplicate jobs are not enqueued.

Response `200`:
```json
{ "queuedCount": 42 }
```

Errors:
- `401` if not authenticated.
- `403` if the caller is authenticated but not an `ADMIN`.

---

## `GET /api/artists/autocomplete`

**Public.** Case-insensitive substring search over artist names, for a search-as-you-type field.

Query params:

| param   | default | notes                                    |
|---------|---------|--------------------------------------------|
| `query` | —       | **required.** Blank/missing returns `[]` rather than erroring. |
| `limit` | `10`    | max results, sorted alphabetically by name |

Response `200`:
```json
[
  { "id": 1, "name": "Artist One" },
  { "id": 2, "name": "Artist Two" }
]
```

---

## `POST /api/artists`

**Requires a JWT with role `EDITOR` or `ADMIN`.** Creates an artist.

Request:
```json
{ "name": "Artist One" }
```

Response `200`: `{ "id": 1, "name": "Artist One" }`. `409` `"Artist already exists"` if the name
already exists (case-insensitive).

---

## `PUT /api/artists/{id}`

**Requires a JWT with role `EDITOR` or `ADMIN`.** Renames an artist.

Request: `{ "name": "New Name" }`

Response `200`: the updated artist. `404` if the artist doesn't exist.

---

## `DELETE /api/artists/{id}`

**Requires a JWT with role `EDITOR` or `ADMIN`.** Deletes an artist and untags it from every track that
referenced it (tracks themselves are not deleted). Response: `204 No Content`, or `404` if the artist
doesn't exist.

---

## `GET /api/genres`

**Requires a valid JWT** (any role) — unlike the rest of genre browsing below, this isn't public,
since the result is personalized (`syncEnabled`) even though the genre set itself isn't
caller-specific. This is what the desktop client uses to decide which genres to sync locally.

Returns every genre that exists, sorted alphabetically by name, each annotated with whether the
caller has sync enabled for it (see the sync endpoints below). There is no separate "subscribe"
concept for genres (unlike playlists) — genres have no owner and the web UI's genre list always
shows every genre unconditionally, so sync is the only thing this flag controls.

Response `200`:
```json
[
  { "id": 2, "name": "Deep House", "syncEnabled": false },
  { "id": 1, "name": "Tech House", "syncEnabled": true }
]
```

---

## `GET /api/genres/autocomplete`

**Public.** Case-insensitive substring search over genre names, for a search-as-you-type field.

Query params:

| param   | default | notes                                    |
|---------|---------|--------------------------------------------|
| `query` | —       | **required.** Blank/missing returns `[]` rather than erroring. |
| `limit` | `10`    | max results, sorted alphabetically by name |

Response `200`:
```json
[
  { "id": 1, "name": "Tech House" },
  { "id": 2, "name": "Deep House" }
]
```

---

## `GET /api/genres/distribution`

**Public.** How many tracks are tagged with each genre, most-tagged first. A genre with zero tagged
tracks is omitted entirely rather than returned with `count: 0`.

Response `200`:
```json
[
  { "name": "Tech House", "count": 42 },
  { "name": "Deep House", "count": 17 }
]
```

---

## `GET /api/genres/{name}/tracks`

**Public.** Same backend-driven search/sort/paging as `GET /api/tracks`, scoped to tracks tagged with
this genre — `{name}` is matched case-insensitively against the genre's name (not an id). A track
tagged with multiple genres appears under each of them.

Query params (all optional, identical semantics to `GET /api/tracks`): `page`, `size`, `sortBy`,
`direction`, `query` (further text-searches within this genre's tracks).

Response `200`: same shape as `GET /api/tracks`. `404` if no genre with that name exists.

---

## `GET /api/genres/{name}/download`

**Requires a valid JWT** (any role) — unlike the rest of `GET /api/genres/**`, this isn't public,
since actually downloading audio bytes is more sensitive than browsing metadata. `{name}` is matched
case-insensitively, same as `GET /{name}/tracks`. Streams every track tagged with this genre (the
full set, not paged) as a single ZIP file.

Response `200`: `Content-Type: application/zip`. `Content-Disposition: attachment;
filename="{GenreName}.zip"` (sanitized for Windows/macOS). Same per-entry naming, duplicate-name
suffixing, empty-genre, and missing-file-on-disk behavior as `GET /api/playlists/{id}/download`
above.

`404` if no genre with that name exists. `401` if not authenticated.

---

## `POST /api/genres`

**Requires a JWT with role `EDITOR` or `ADMIN`.** Creates a genre.

Request:
```json
{ "name": "Tech House" }
```

Response `200`: `{ "id": 1, "name": "Tech House" }`. `409` `"Genre already exists"` if the name
already exists (case-insensitive).

---

## `PUT /api/genres/{id}`

**Requires a JWT with role `EDITOR` or `ADMIN`.** Renames a genre.

Request: `{ "name": "New Name" }`

Response `200`: the updated genre. `404` if the genre doesn't exist.

---

## `DELETE /api/genres/{id}`

**Requires a JWT with role `EDITOR` or `ADMIN`.** Deletes a genre and untags it from every track that
referenced it (tracks themselves are not deleted). Also removes every sync toggle pointing at it.
Response: `204 No Content`, or `404` if the genre doesn't exist.

---

## `POST /api/genres/{name}/sync`

**Requires a valid JWT — any role.** Marks this genre to be downloaded to the caller's local
library by the desktop app, matched case-insensitively by name (not id) — same lookup as
`GET /api/genres/{name}/tracks`. Reflected as `syncEnabled` on `GET /api/genres`; has no effect on
the web UI's genre list, which always shows every genre regardless of sync state. Idempotent:
enabling sync twice is a no-op the second time.

Response `200`: `{ "id": 1, "name": "Tech House", "syncEnabled": true }`.

`404` if no genre with that name exists.

---

## `DELETE /api/genres/{name}/sync`

**Requires a valid JWT — any role.** Disables sync for the caller, matched case-insensitively by
name. Idempotent: disabling when not enabled is a no-op.

Response `200`: `{ "id": 1, "name": "Tech House", "syncEnabled": false }`.

`404` if no genre with that name exists.

---

## `GET /api/playlists`

**Requires a valid JWT** (any role) — unlike track/artist/genre listing, this isn't public, since the
result is personalized (viewing order, `subscribed`) even though the playlist set itself isn't
caller-specific (see below).

Query params:

| param          | default | notes                                                                 |
|-----------------|---------|-------------------------------------------------------------------------|
| `editableOnly` | `false` | when `true`, only playlists the caller can add/remove tracks on are returned (see `canEditTracks` below) |

Returns every playlist that exists, regardless of its public/private flag or the caller's
subscription status (see `subscribed` below and the subscription endpoints further down). Ordered
**most-recently-viewed-by-the-caller first** (viewing is recorded by `GET /api/playlists/{id}`,
below); playlists the caller has never viewed sort after every viewed one, most-recently-created
first among themselves.

A frontend showing "my" playlists (e.g. a sidebar) should filter this list client-side to entries
where `subscribed` is `true` **or** `ownerUsername` matches the caller — an owner isn't necessarily
subscribed to their own playlist (they can unsubscribe from it like anyone else without losing
ownership or access), so `subscribed` alone would incorrectly hide it. This endpoint intentionally
returns the full set (subscribed or not) so callers can also use it to find playlists to subscribe
to or add tracks to.

`syncEnabled` is entirely independent of `subscribed` — it's what the desktop app uses to decide
whether to download this playlist's tracks locally (see `POST/DELETE .../sync` below). Unlike
`subscribed`, ownership never implies `syncEnabled`: an owner must explicitly enable sync on their
own playlists too, same as anyone else.

Each entry also includes `topGenres`: up to 3 genre names, ranked by how many of the playlist's
tracks carry that genre (ties broken alphabetically); an empty array if the playlist has no tracks
or none of its tracks have genres assigned.

Response `200`:
```json
[
  {
    "id": 1,
    "name": "Peak Time",
    "isPublic": true,
    "ownerUsername": "tom",
    "createdAt": "2026-08-29T14:03:11.123Z",
    "trackCount": 12,
    "subscribed": true,
    "syncEnabled": false,
    "topGenres": ["Techno", "House"]
  }
]
```

---

## `GET /api/playlists/{id}`

**Requires a valid JWT.** Fetches a single playlist's metadata (not its tracks — see
`GET /api/playlists/{id}/tracks` below for those). Also records that the caller viewed this playlist
just now — this is what drives the ordering of `GET /api/playlists` above.

Any playlist is viewable by any authenticated user, regardless of its public/private flag — the flag
only gates edit rights (see `canEditTracks` below), not visibility.

Response `200`:
```json
{
  "id": 1,
  "name": "Peak Time",
  "isPublic": true,
  "ownerUsername": "tom",
  "createdAt": "2026-08-29T14:03:11.123Z",
  "canEditTracks": true,
  "subscribed": true,
  "syncEnabled": false,
  "trackCount": 12
}
```
`canEditTracks` tells the frontend whether the caller is allowed to add/remove tracks on this
playlist right now (see the rule under `POST .../tracks` below) — computed server-side so the
frontend doesn't need to re-derive it. `subscribed` reflects the caller's own subscription (see
`POST .../subscription` below) — unrelated to `canEditTracks` and to ownership. `syncEnabled`
reflects the caller's own sync toggle (see `POST .../sync` below) — independent of `subscribed`,
`canEditTracks`, and ownership alike.

`404` if the playlist doesn't exist.

---

## `GET /api/playlists/{id}/tracks`

**Requires a valid JWT** (same as `GET /api/playlists/{id}` above — `404` only if the playlist doesn't
exist). Backend-driven search/sort/paging over this one playlist's tracks —
same query params, same response shape, and same `sortBy`/`direction` semantics as `GET /api/tracks`,
just scoped to this playlist instead of the whole library.

Query params (all optional): `page`, `size`, `sortBy`, `direction`, `query` — identical to
`GET /api/tracks` above, **except `sortBy` defaults to `position`** here (the playlist's own
manual/drag-reordered order — see `PUT .../tracks/{trackId}/position` below), not `title`.

Response `200`: same shape as `GET /api/tracks`.

---

## `GET /api/playlists/{id}/download`

**Requires a valid JWT** (same as `GET /api/playlists/{id}` above — `404` only if the playlist doesn't
exist). Streams every track in the playlist as a single ZIP file.

Response `200`: `Content-Type: application/zip`. `Content-Disposition: attachment;
filename="{PlaylistName}.zip"` (sanitized for Windows/macOS). Each entry inside the ZIP is named
`"{Title} - {Artist(s)}.{ext}"`; two tracks that would produce the same name (e.g. duplicate
title+artist) get a `" (2)"`, `" (3)"`, … suffix so neither overwrites the other. An empty playlist
still produces a valid (empty) ZIP rather than an error. A track whose file is unexpectedly missing
from disk is silently skipped rather than failing the whole download.

`404` if the playlist doesn't exist.

---

## `POST /api/playlists`

**Requires a JWT with role `EDITOR` or `ADMIN`.** Creates a playlist owned by the caller. The owner is
automatically subscribed to it (see `POST .../subscription` below), so it shows up in their own
subscribed-playlists view right away. Sync is **not** auto-enabled — the owner must explicitly call
`POST .../sync` like anyone else if they want it downloaded to their own desktop library.

Request:
```json
{ "name": "Peak Time", "isPublic": true }
```

Response `201`: the created playlist, same shape as one entry from `GET /api/playlists`
(`subscribed: true`, `syncEnabled: false`).

---

## `POST /api/playlists/{id}/copy`

**Requires a JWT with role `EDITOR` or `ADMIN`.** Creates a brand-new playlist owned by the caller,
seeded with a one-time snapshot of the source playlist's (`id` in the path) current tracks. The copy
is fully independent afterward — there is no ongoing link to the source; adding or removing tracks on
either playlist has no effect on the other. The owner is automatically subscribed to the new playlist,
same as `POST /api/playlists` above — and, likewise, sync is not auto-enabled on it either.

Any authenticated `EDITOR`/`ADMIN` can copy any playlist regardless of who owns it or its
public/private flag — copying only requires read access to the source, which every authenticated user
already has (see `GET /api/playlists/{id}` below), not edit rights on it.

Request: same shape as `POST /api/playlists` — this is the name/visibility for the **new** playlist,
unrelated to the source playlist's own name/visibility.
```json
{ "name": "Peak Time (Copy)", "isPublic": false }
```

Response `201`: the newly created playlist, same shape as one entry from `GET /api/playlists`
(`subscribed: true`, `trackCount` matching the source playlist's track count at the moment of copying).

Errors:
- `404` if the source playlist doesn't exist.
- `403` if the caller isn't `EDITOR`/`ADMIN`.

---

## `PUT /api/playlists/{id}`

**Requires a JWT with role `EDITOR` or `ADMIN`, and the caller must be the playlist's owner** — unlike
track membership (`POST .../tracks` below), renaming or changing a playlist's public/private flag is
**not** open to every `EDITOR`/`ADMIN` on a public playlist, only to whoever created it. There is no
admin override.

Request: same shape as `POST /api/playlists` — replaces both fields.
```json
{ "name": "New Name", "isPublic": false }
```

Response `200`: the updated playlist, same shape as one entry from `GET /api/playlists`.

Errors:
- `404` if the playlist doesn't exist.
- `403` if the caller isn't its owner.

---

## `DELETE /api/playlists/{id}`

**Same permission rule as `PUT /api/playlists/{id}` above — owner only.** Deletes the playlist itself
(not its tracks — the tracks stay in the library). Also removes every subscription, sync toggle, and
last-viewed record pointing at it.

Response: `204 No Content`. Same `403`/`404` semantics as `PUT /api/playlists/{id}`.

---

## `POST /api/playlists/{id}/subscription`

**Requires a valid JWT — any role.** Subscribes the caller to this playlist. This is what determines
whether a playlist shows up in a caller-scoped view like a sidebar (via `subscribed` on
`GET /api/playlists`/`GET /api/playlists/{id}`) — separate from visibility, from edit rights, and
from sync (see `POST .../sync` below — subscribing has no effect on what the desktop app downloads).
Any authenticated user can subscribe to any playlist, public or private. Idempotent: subscribing
twice is a no-op the second time.

Response `200`: the playlist, same shape as `GET /api/playlists/{id}` (`subscribed: true`).

`404` if the playlist doesn't exist.

---

## `DELETE /api/playlists/{id}/subscription`

**Requires a valid JWT — any role.** Unsubscribes the caller. Idempotent: unsubscribing when not
subscribed is a no-op. Note this applies even to a playlist's own owner — unsubscribing from your own
playlist removes it from your subscribed-playlists view too (ownership is unaffected; you can still
open and edit it directly). Has no effect on `syncEnabled` — see `POST/DELETE .../sync` below.

Response `200`: the playlist, same shape as `GET /api/playlists/{id}` (`subscribed: false`).

`404` if the playlist doesn't exist.

---

## `POST /api/playlists/{id}/sync`

**Requires a valid JWT — any role.** Marks this playlist to be downloaded to the caller's local
library by the desktop app (`syncEnabled` on `GET /api/playlists`/`GET /api/playlists/{id}`) — fully
independent of `POST .../subscription` above: enabling sync neither requires nor implies a
subscription, and vice versa. **Ownership doesn't auto-enable sync either** — every caller, owner or
not, must call this explicitly for each playlist they want synced. Idempotent: enabling sync twice is
a no-op the second time.

Response `200`: the playlist, same shape as `GET /api/playlists/{id}` (`syncEnabled: true`).

`404` if the playlist doesn't exist.

---

## `DELETE /api/playlists/{id}/sync`

**Requires a valid JWT — any role.** Disables sync for the caller. Idempotent: disabling when not
enabled is a no-op. Has no effect on `subscribed` — see `POST/DELETE .../subscription` above.

Response `200`: the playlist, same shape as `GET /api/playlists/{id}` (`syncEnabled: false`).

`404` if the playlist doesn't exist.

---

## `POST /api/playlists/{id}/tracks`

**Requires a JWT with role `EDITOR` or `ADMIN`, and permission on this specific playlist** — allowed
only if the playlist is public, **or** the caller owns it. (A plain role check isn't enough: an
`EDITOR` who doesn't own a private playlist can't add tracks to it either.)

Request:
```json
{ "trackId": 5 }
```

Response `200`: the updated playlist, same shape as `GET /api/playlists/{id}`.

Errors:
- `404` if the playlist doesn't exist.
- `403` if the caller doesn't have edit rights on it (e.g. a public playlist and the caller is only
  `USER`, or a private playlist they don't own even though they are `EDITOR`/`ADMIN`).
- `404` `"Track not found"` if `trackId` doesn't exist.

---

## `DELETE /api/playlists/{id}/tracks/{trackId}`

**Same permission rule as `POST .../tracks` above.** Removes a track from the playlist; no error if
the track wasn't in the playlist to begin with.

Response `200`: the updated playlist, same shape as `GET /api/playlists/{id}`. Same `403`/`404`
semantics as `POST .../tracks`.

---

## `PUT /api/playlists/{id}/tracks/{trackId}/position`

**Same permission rule as `POST .../tracks` above.** Moves `trackId` to a new position within the
playlist's manual order — this is what backs drag-to-reorder in the web app; it has no effect on
downloading/syncing, which never depends on this order. The new order is shared: every viewer sees it,
not just the caller.

Request:
```json
{ "afterTrackId": 5 }
```
`afterTrackId` is the id of the track the moved track should end up immediately after; `null` (or
omitted) moves it to the very front of the playlist. Resolved against the playlist's actual current
order server-side — the caller doesn't need to know every other track's position, or even have the
whole playlist loaded.

Response `200`: the updated playlist, same shape as `GET /api/playlists/{id}`.

Errors:
- `404` if the playlist doesn't exist, if `trackId` isn't a member of it, or if `afterTrackId` is given
  but isn't a member of it either.
- `400` if `afterTrackId` equals `trackId` (a track can't be positioned after itself).
- `403` if the caller doesn't have edit rights on the playlist (same rule as `POST .../tracks`).

---

## `GET /api/playlists/track/{trackId}`

**Requires a valid JWT** — no role or ownership requirement. Returns the IDs of all playlists that
contain the given track, regardless of public/private status. Used to drive checkmarks in the
frontend's "Add to Playlist" menu.

Response `200`:
```json
[1, 4, 9]
```

A `trackId` that doesn't exist, or that isn't in any playlist, simply returns `[]` — no `404`.

---

## Crate Digger (`/api/dig/{playlistId}/...`)

Swipe-style track discovery for one playlist. **Every endpoint requires a JWT with role `EDITOR` or
`ADMIN`, and edit permission on the playlist** (same rule as `POST /api/playlists/{id}/tracks`).
Errors on every endpoint: `404` if the playlist doesn't exist, `403` if the caller can't edit it.

Recommendations are recomputed from the playlist on every call, from four pools. All of them
exclude tracks already in the playlist, tracks the caller declined **for this playlist**, and tracks
whose status isn't `READY`:
- `DIRECT`: tracks sharing a genre with the playlist.
- `SIBLING`: tracks carrying a *sibling* genre, meaning a genre that appears on some track next to
  one of the playlist's genres but isn't one of them.
- `BPM_MATCH`: tracks within 4 BPM of the playlist's average BPM, excluding anything already in the
  `DIRECT`/`SIBLING` pools above.
- `WILDCARD`: any remaining track, used only once the pools above are all empty, or when the
  playlist has no genres or BPM data yet.

While more than one of `DIRECT`/`SIBLING`/`BPM_MATCH` has candidates, a card comes from each with
odds proportional to its weight (`DIRECT` 55%, `SIBLING` 25%, `BPM_MATCH` 20%). Within a pool the
pick is uniformly random. Adding a track (via `POST /api/playlists/{id}/tracks`) widens the pools
from the next call onwards — a new genre grows `DIRECT`/`SIBLING`, a track that shifts the
playlist's average BPM changes the `BPM_MATCH` window.

### `GET /api/dig/{playlistId}/next`

Query params: `exclude` (optional, repeatable or comma-separated track ids). These are cards the
client already has queued, so the same card isn't served twice.

Response `200`:
```json
{
  "track": { "id": 42, "title": "...", "...": "same shape as GET /api/tracks/{id}" },
  "tier": "SIBLING",
  "matchedGenre": "Deep House",
  "viaGenre": "Techno"
}
```
`matchedGenre` is the playlist genre the track shares (`DIRECT`) or the sibling genre that got it
picked (`SIBLING`). `viaGenre` is set only for `SIBLING`: the playlist genre `matchedGenre` is
related to. Both are `null` for `BPM_MATCH` and `WILDCARD`.

Response `204` (no body): every candidate has been added or declined. Restart with
`DELETE /api/dig/{playlistId}/declines`.

### `GET /api/dig/{playlistId}/genres`

Response `200`: the playlist's distinct genre names, sorted, e.g. `["Deep House", "Techno"]`.

### `POST /api/dig/{playlistId}/declines`

Records a skip for this playlist and caller. Declining the same track twice is a no-op.

Request:
```json
{ "trackId": 42 }
```
Response `204`. `404` `"Track not found"` if `trackId` doesn't exist.

### `DELETE /api/dig/{playlistId}/declines/{trackId}`

Undoes one skip. Response `204`, also when there was nothing to undo.

### `DELETE /api/dig/{playlistId}/declines`

Restarts the deck: forgets all of the caller's skips for this playlist. Other users' skips and other
playlists are untouched. Response `204`.

---

## Not yet implemented

Flagging gaps a frontend might expect but that don't exist yet: no "forgot password" email flow (only
`POST /api/auth/change-password` for a logged-in user — there's no mail service in this app), no way to
list/revoke outstanding registration codes, no cancelling a queued/in-progress analysis, no
push/WebSocket variant of `GET /api/tracks/queue` (polling only), and no way to transfer a playlist's
ownership to another user.
