# CLAUDE.md — Synthicate

Synthicate is a collaborative jukebox for parties. A Host creates a room and plays music through YouTube in their browser. Guests join with a 4-character code, search for songs, and vote them up in a real-time queue.

## How we work
- One phase at a time (see "Phases" below). Don't start the next phase until the user confirms.
- Each phase starts in Plan mode: propose files to create or change, wait for approval, then write code.
- Run the phase's acceptance checks and report the results. Make one commit per phase: `phase-N: <summary>`.
- Keep this file current: update the contracts, commands, and layout whenever they change.
- **Never commit secrets.** Each service has a `.env.example`. Real values live in GitHub Actions secrets and in `.env` on the Proxmox server only. `.env` is gitignored.

## Stack
| Layer | Choice |
|---|---|
| Frontend | React (Vite) + TypeScript + Tailwind CSS + Zustand. Mobile-first Guest UI, TV/desktop Host UI. English UI, with all strings in `frontend/src/i18n/en.ts`. |
| Backend | Go: `net/http` + `chi`, `gorilla/websocket`, official MongoDB driver. A single instance with an in-memory WebSocket hub. |
| Search | Python FastAPI + `ytmusicapi`. Only search and radio. Called only by the Go backend. |
| Database | MongoDB: rooms, host sessions, queue. A TTL index on `expiresAt` expires rooms after 12 h. |
| Playback | YouTube iFrame Player API (`react-youtube`), only in the Host browser. Ad-free playback comes from the Host's YouTube Premium session. |
| Infra | **Runs locally on the owner's PC** and is shared with a Cloudflare **quick tunnel** (`cloudflared tunnel --url …`, a random `*.trycloudflare.com` URL each run). Docker is used for MongoDB and the search service. GitHub Actions runs CI (tests only). *(The Proxmox / GHCR / Watchtower / named-tunnel deployment was dropped on 2026-11-14.)* |

Expected scale: about 5 concurrent rooms, up to 50 guests each.

## How it's used (deployment context)
- **The Host is the owner's PC:** a desktop Chrome tab, signed in to YouTube Premium, **streamed to Discord (Go Live)** with its audio.
- **Guests are remote friends.** They watch and listen on Discord and vote on the website from a phone *or* a desktop.

What this means for each phase:
- **Phase 4 (Host view):** design it as a **1080p stream canvas**: a large room code and QR (scannable from the stream), now playing, and up next. Keep host controls out of the way of the stream (a collapsible panel and keyboard shortcuts). Tip for the owner: if Discord shows a black window, turn off Chrome's hardware acceleration. Don't minimize the streamed window.
- **Phase 5 (Guest view):** responsive for phone **and** desktop, not mobile-only. Guests hear the music late, through the Discord stream delay, but the site updates in real time.
- **Phase 6 (deploy):** the Cloudflare Tunnel is **required**, because guests aren't on the LAN. LAN-only testing is for development only.

## Repo layout
```
/search-service    Python FastAPI service (search + radio)
/backend           Go API + WebSocket hub
/frontend          React SPA (Host and Guest views)
/spike             Phase 0 throwaway experiments (not part of the app)
/scripts           party.sh (real parties), dev.sh (dev stack), e2e.sh (browser tests), connect-ytmusic.sh (account sign-in)
/.github/workflows CI/CD (deploy.yml)
```

## Naming conventions
- **JSON on the wire:** `camelCase` keys (`videoId`, `durationSeconds`, `addedBy`). WebSocket `type` values: `snake_case` (`queue_updated`).
- **Mongo fields:** `camelCase` (`roomCode`, `expiresAt`).
- **Go:** standard Go style. Packages are lowercase single words (`room`, `hub`, `search`). Exported types use `PascalCase` with `json:"camelCase"` / `bson:"camelCase"` tags.
- **Python:** `snake_case` internally, with Pydantic models that serialize to camelCase.
- **TypeScript:** `PascalCase` for types and components, `camelCase` for variables and functions. Component files are `PascalCase.tsx`, and hooks are named `useX.ts`.
- **Env vars:** `UPPER_SNAKE_CASE`, prefixed by service where ambiguous (`SEARCH_SERVICE_URL`, `MONGO_URI`).
- **Room codes:** 4 characters from `ABCDEFGHJKMNPQRSTUVWXYZ23456789` (no `O/0/I/1/L`).

## Product rules (summary — the full spec is the build plan)
- **Single-room mode (Phase 8):** one party at a time, and the UI has no room codes.
  - Guests open the **base URL `/`**. It finds the running party (`GET /api/session`), waits with "Waiting for the party to start" if there's none, and **auto-joins the next party** after one ends. A ban only lasts for that party.
  - **`/host`** starts the party with no confirmation (`POST /api/session/host`). If one is running it takes it over, with a fresh host token rotated through the room actor.
  - Room codes still exist internally (DB, `/ws?room=`).
- **Roles (Phase 9):** Host (the `/host` connection), **Moderator** (promoted by the host from the people list, by public ID, for that party only), Guest.
  - **Co-host (Phase 11):** a guest whose nickname matches `COHOST_NICKNAME` (trimmed, case-insensitive; empty = off) gets role `cohost`, meaning **every host power** except the player messages (`host_pop_next`, `song_error`, `host_playback` stay with the `/host` tab).
    - Its nickname is replaced server-side with "Host" (`CohostDisplayName`), so the secret never reaches the roster or "added by". It shows with a "Co-host" badge.
    - It's exempt from the song limit and the lock, and its songs are host picks. It can promote and revoke, clear the queue, toggle videos, import and end the party.
    - Moderators can't ban it, and it can't be made a moderator.
    - The guest page shows it the full controls panel (no QR toggle) plus promote buttons.
    - Party mode reads the name from the gitignored `party.local.env` (see `party.env.example`).
  - Moderators can do everything the host can **except** end the party, promote or revoke, clear the queue, toggle videos, import playlists, and the host-only browser UI (QR toggle, Copy public link). The server answers those with `not_allowed`.
  - Moderators are exempt from the song limit and the lock. They can't ban the host or other moderators. Banning a moderator removes the role.
  - Player-originated messages (`host_pop_next`, `song_error`, `host_playback`) are host-only.
- **Host controls (Phase 9):**
  - The QR code is hidden by default (`Q` / Show QR).
  - **Copy public link** (host only).
  - **Restart song** (host or moderator, `R`). The Host player follows server-commanded timeline changes (moderator pause/resume, restarts) when it's more than 2 s off.
  - **Clear queue** (host only, with confirmation). It empties the queue, and autoplay holds until the next song starts or someone requests a song. The hold is only set while a song is playing, and a hold with nothing playing is released by the next refill check (it used to stick forever, saved with the room, so a restarted party never got autoplay).
  - **Accept music videos** (host only). When off, video requests are rejected (`videos_disabled`), radio and import skip videos, and queued videos stay.
  - **Playlist import** (host only): a public YouTube Music playlist, up to 200 tracks, added in playlist order. Auto-generated `RDCLAK…` mixes need sign-in and fail with `import_failed`.
  - **Imports (Phase 10)** start with **0 votes** and are marked `imported` (badge "Playlist"). **Everyone can vote for them, the importer (host) included** (the Phase 10 importer lock was removed after Phase 11 at the owner's request; `cannot_vote_import` and `canVote` no longer exist).
- **Remove own song + vote-off (Phase 20;** `room/voteoff.go`**):**
  - A guest can remove a song **they added while nobody else voted for it** (their automatic vote doesn't count; `room.CanRemoveOwn`, `remove_own_song`). Not autoplay. It frees their song-limit slot.
  - **Vote-off:** a separate remove vote per song (`RemoveVoters`, guest IDs). The song leaves when remove votes ≥ `room.RemoveNeeded` = `max(3, ceil(66% × people))`, where people = the people present (public IDs, tabs merged) **minus the song's adder**. Host, co-host and moderators count and may vote (they also keep instant Remove; their guest page shows the count read-only).
  - **Present** (`RoomHub.presentIDs`) = connected now, plus anyone who left less than `VoteOffLeaveGrace` (30 s) ago and isn't banned, so a refresh doesn't lower the threshold. After a real leave (`cmdLeave`, not a host-tab replacement or a slow client) the hub rechecks once the grace has passed (`voteOffC` timer, `ApplyVoteOffs`); a ban rechecks right away.
  - Upvote and remove vote are **mutually exclusive** per guest (a remove vote drops your upvote; an upvote or add-as-upvote drops your remove vote).
  - **Can't be voted off:** host picks, pinned songs, the playing song; the adder can't vote on their own song.
  - **When voted off:** removed, the adder's tabs get `error song_voted_off`, and the video is **blocked for guests for 30 min** (`Room.VotedOff`, `voted_off`; host/mods exempt like the lock); autoplay skips it (`AddAutoplay`, `AutoplayExclude(now)`). Bans strip remove votes.
  - Joins/leaves rebroadcast the queue only while some song has remove votes (the "n/needed" changed).
  - UI: `RemoveMineButton` (`remove-mine`) and `VoteOffButton` (`vote-off`, `data-remove-votes`/`data-remove-needed`; "Remove n/need" once voted; read-only `vote-off-count` on host rows) in `components/ui/queue.tsx`.
- **Listen-along (Phase 8):** every guest plays the music on their own device by default, synced to the host's timeline.
  - **Always on (Phase 13):** the "Do not listen on this device" opt-out was removed; guests silence their device with the volume slider or mute. Volume is per device and never sent anywhere.
  - Guest playback failures (ads without Premium, blocked videos, stream errors) are handled **only on that device**, with a quiet status line. Guest players never send messages.
- **YouTube Music catalog (Phase 8):** search returns YouTube Music **songs** (official audio tracks, labeled "ATV") and **official music videos** ("OMV"), each labeled Song/Video. User uploads and podcasts are dropped.
  - `add_song` only accepts songs the server itself got from YouTube Music search or radio, and uses the server's own metadata (`CATALOG_ENFORCE`).
  - Playback still uses YouTube's iframe player: YouTube Music has no embeddable player.
- **Autoplay buffer (Phase 8):** radio keeps about `AUTOPLAY_TARGET` (10) songs queued, seeded by the current song, else the last played, else the top request. A seed that yields nothing new isn't retried until the seed changes.
- **Account-personalized autoplay (Phase 11):** with a YouTube Music account connected (`scripts/connect-ytmusic.sh` saves the gitignored `search-service/.auth/browser.json`; `party.sh` and `dev.sh` mount it and set `YTM_AUTH_FILE`), autoplay fills from **`/foryou`** instead of the current song's radio.
  - `/foryou` (rewritten after Phase 13) only uses **music the account knows**: liked songs (up to 500), listening history, and tracks from its personal mixes (My Supermix, My Mix N, Archive Mix, other "Mixed for you"; **never Discover Mix / New Release Mix**) **whose artist appears in the likes or history** (strangers dropped unless the account is brand new). The pool is cached 30 min; when a refresh fails (e.g. the login died) the last known pool keeps being used instead of strangers' radio.
  - The backend sends **`exclude`** (queued + playing + last 50 played) and **`videos=false`** when music videos are off, so For You only returns fresh picks and rarely falls back to song radio. Songs come first: official videos are capped at a fifth (`prefer_songs`), also for `/radio`.
  - Song radio, the last resort, tries **several seeds** (`room.RadioSeeds`: current, then recently played, then requests); a seed that adds nothing (e.g. a video's radio while videos are off) is skipped until the current song changes, so autoplay doesn't go silent after Clear queue + skip.
  - For You needs **no seed song**, so with an account connected a brand-new party fills its queue (and starts playing) as soon as the host opens. Without an account, autoplay still waits for the first song (song radio needs a seed).
  - It falls back to song radio for the current song when For You adds nothing new or errors. On `not_connected` it uses song radio and rechecks after 10 min.
  - `AUTOPLAY_SOURCE=radio` turns it off.
  - The signed-in client also serves `/radio`, `/playlist` and `/mix`, falling back to anonymous if the login fails (so private playlists import too).
  - Not covered by e2e (it needs the owner's account; `e2e.sh` sets `DJ_NO_YTM_AUTH=1`).
  - **Header cleaning:** headers copied from Chrome can include `content-encoding: gzip` (YouTube then answers every signed-in call with 400 HTML, and everything silently fell back to anonymous radio) and fake header names (the request line, the host). `clean_auth_headers()` keeps only real header names, minus `content-/accept-encoding`, `content-length/-type`, `host`, `priority`, `sec-*`; it runs when the service loads the file and in `connect-ytmusic.sh` (which rewrites the file cleaned).
  - `/foryou` reads `get_home(limit=12)` (the "Mixed for you" shelf is far down), ranks personal mixes (`RDTMAK…`: Supermix, then Discover Mix, then "Mixed for you", then others), takes up to 3, and seeds radio from "Quick picks" / "Your daily discover" / "Listen again" songs (else a liked song). Cached 1 h.
- The Host gets a room code and a **host token** (stored in `localStorage`; only its hash is stored in the DB). Guests see a "Host disconnected" banner while the Host is away.
- Rooms expire 12 h after creation or last activity. The Host can close a room manually.
- Guests are anonymous: a UUID in `localStorage` plus an optional nickname.
- Adding a song that is already queued counts as an upvote. Each guest has one toggleable vote per song. **Song limit (Phase 7):** the host sets "songs per person" (∞ / 1 / 2 / 3 / 5 / 10), **default ∞**. Lowering it never removes songs; it only blocks new adds. The host is exempt.
- **Sort order (Phase 10, vote-first):** votes desc → tier (requests and imports before autoplay) → the adder with the fewest songs played so far → oldest `addedAt` → insertion order (`seq`) → id. So an **upvoted autoplay song passes 0-vote requests and imports**; voting doesn't turn it into a request. Pins still override (below).
- **Pins (Phase 7):** a song the host drags is **pinned to that slot**. Votes still count but don't move it, and the unpinned songs fill around it.
  - A pinned slot moves up as songs play (`PinSlot` = "N songs from now").
  - Collisions push the other pin down one.
  - Unpin returns the song to vote order.
  - Autoplay songs can be pinned, and real requests can be pinned below autoplay.
- **Host picks (Phase 7):** songs the host adds (or promotes from autoplay) carry `byHost` and show a "Host pick" badge. Pinned songs show "Pinned by host".
- Search drops tracks longer than 10 minutes. The Go layer rate-limits and caches search results.
- When the queue is empty, the backend asks for radio tracks based on the last played song and queues them as autoplay items (0 votes, not counted toward any cap).
- Host-only actions: skip, remove song, pause/resume, ban guest, lock/unlock queue, close room.
- **Decisions made in Phase 3:**
  - The lock blocks **adding** songs only; voting stays open.
  - The host is exempt from the song limit and the lock.
  - A ban removes the guest's pending songs and votes, kicks them, and blocks rejoining (it can be evaded by clearing localStorage, which is accepted).
  - A new host tab replaces the old one.
  - Adding a song that's already queued as autoplay **promotes** it to a real request (the song limit applies).

## Security model (Phase 17; `backend/internal/httpsec`)
- **Host-only:** creating a party / claiming the host (`POST /api/rooms`, `/api/session/host`) and `/api/presence` refuse requests with proxy headers (`httpsec.ViaProxy`: cloudflared always adds `CF-Connecting-IP`/`Cf-Ray`).
- **DNS rebinding (party mode = `HOST_ONLY_ROOMS`):** `hostAllowlist` middleware answers only Host names in loopback + `PUBLIC_URL` + `ALLOWED_ORIGINS` hosts + `ALLOWED_HOSTS` (env, comma list); anything else gets `421 misdirected_request` (also `/ws`). Off outside party mode (dev/server).
- **CSRF (always):** the two POSTs above go through `sameSite`. `Sec-Fetch-Site: cross-site`, or an `Origin` failing `httpsec.OriginAllowed` (the allowlist, else same host; the same rule as the WebSocket `CheckOrigin`), gets `403 cross_site`.
- **WebSocket per-IP limits for tunnel visitors** (`hub/connguard.go`, before upgrading): 10 connections at once then 1 every 3 s; 12 open at once. Over a limit gets `429 rate_limited` / `too_many_connections`. Direct requests (the host PC, local tests) are exempt. Joins and renames are new connections, so this also slows guessing the co-host name; a `COHOST_NICKNAME` under 10 characters (`server.MinCohostSecret`) gets a warning from `party.sh`, `Synthicate.exe` and the server log.
- **Nicknames:** `sanitizeNickname` also strips Unicode format characters (Cf: zero-width, bidi). A guest whose name is host/co-host/cohost (any case) shows as "Guest" (`reservedNickname`, checked after the co-host secret).
- **Headers:** every response has `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin` (the YouTube player needs it) and `Permissions-Policy` (no camera/mic/geolocation/payment/usb).
  - The built app (`StaticHandlerFS`) also gets `api.ContentSecurityPolicy`: self + `www.youtube.com s.ytimg.com` scripts (**scheme-less on purpose**: on `http://localhost` the YouTube library loads `http://www.youtube.com/iframe_api`, which an `https://` source would block), a `www.youtube.com` frame, any https image (album art hosts vary), `object-src 'none'`, `base-uri 'none'`, `frame-ancestors 'none'`.
- **Search service:** Starlette `TrustedHostMiddleware`: loopback + `ALLOWED_HOSTS`; anything else gets 400 (a rebinding page can't call `/rate` or `/account`).
- **Windows app:** `launcher.RestrictToUser` makes `auth\` private after `connect` and at every start: the **folder** gets `icacls /inheritance:r /grant:r <user>:(OI)(CI)F` (no `/T`), then each **file** gets `icacls /reset` so it inherits that. `build-exe.sh --with-login` does the same. Never apply `(OI)(CI)` to files (the first version used `/T`, which left `browser.json` with an empty ACL: "Permission denied" on `connect`).
- **Dependencies:** `golang.org/x/crypto` v0.59.0 (govulncheck clean). The npm advisory (picomatch ReDoS) is in dev tools only (vite/vitest), with no fix released; CI audits production deps only.
- **YouTube API watchdog** (`useDecks`, host and guests): the player library loads `iframe_api` once and never retries. A failed request (`ERR_NETWORK_CHANGED` in tests) left the page silent until a reload. While the active player isn't ready it checks every 8 s for the first minute, then every 30 s, **never giving up**. If the API isn't loaded, it loads the script again (pending players start when it arrives). If the API is there but the player hasn't come up for 20 s, it recreates the decks (`epoch` key). The layout e2e aborts the first `iframe_api` request and checks the player still comes up.

## Phase 19: leak fixes, Dislike, autoplay styles, join alerts, Host Audio Mode, Chaos Mode
- **Memory-leak audit** (frontend timers, listeners, rAF, sockets, media, caches; backend goroutines and maps; Python caches). Fixed:
  - `EffectsLayer`'s 350 ms burn check now uses the engine's tracked `api.later`; `FxEngine` ignores `spawn`/`later`/ghosts after `destroy()` (a late timer used to restart a rAF loop on a detached canvas).
  - The YouTube watchdog keeps **one** retry `<script id="syn-yt-api-retry">` and at most 5 reloads per player epoch (it used to add a tag every retry forever); recreating the decks clears `decksRef`.
  - `LyricsDock`'s module cache and `useSongSearch`'s cache are LRU-bounded (`lib/lru.ts`: 30 / 50).
  - Toasts get one timer each (a new toast used to restart all timers).
  - **Clean:** `RoomSocket`, the players' timers, keyboard and wheel listeners, `SplitPane`; backend room unload, rate limiter and connection guard sweeps, bounded caches; Python caches.
- **Dislike** (host only): `LikeButton.tsx` is a Like/Dislike pair (`like-button`, `dislike-button`, mutually exclusive, click the active one to clear); `host_rate_song` (see the contract).
- **Autoplay styles:** an Autoplay select in the host/co-host controls (`ctl-autoplay-style`); styles needing the account are disabled when the host page knows none is connected; the tooltip lists them. `RecentlyPlayedMax` is now 150.
- **Settings row:** the host's four settings share **one compact row** (Limit · Autoplay · Host audio · Videos, full explanations in tooltips) so every control still fits at 1050×900.
- **Host Audio Mode:** `host_set_host_audio` (`ctl-host-audio`, "Host audio"). Guests: `ListenPlayer` is **unmounted** (no iframe, no media, no sync loop) and replaced by `components/guest/JukeboxCard.tsx` (art, a progress bar from the shared timeline on a 1 s clock, a "Playing on the host's speakers" badge `host-audio-badge`); volume and crossfade are hidden; search, add, votes, Played and lyrics work as usual. Turning it off mounts the player again at the shared position.
- **Join alerts:** `person_joined` → a toast on the host page only (`t.join.joined`).
- **Chaos Mode** (secret, per device, **not in the README**; `src/effects/chaos/`):
  - **Unlock:** toggling the Lyrics button 10 times within 8 s (`registerClick`) switches it on/off (`unlocked` stays, so the 🎉 menu `chaos-menu` remains).
  - **Settings:** on/off (`chaos-enabled`) and an intensity slider (`chaos-level`, 0–4: Subtle · Lively · Wild · Annoying · Very, Very Annoying). Saved as `syn.chaos`. Reduced-motion systems are capped at Subtle.
  - **Effects:** `ChaosLayer` adds one capture listener each for `click`, `pointerover`, `pointerout` and `input` on `document` while on. Interactive elements (`INTERACTIVE`) wiggle via the Web Animations API (`wiggleFrames`, `composite: 'add'`) and burst confetti through its own `FxEngine`. Hover and typing are throttled per level; the top two levels shake the page.
  - **Cleanup:** off/unmount removes the listeners, cancels the running animations and destroys the engine. The `remote` e2e counts document listeners (DevTools protocol) and script animations before and after.

## WebSocket contract (final, Phase 3; source: `backend/internal/hub/protocol.go`)
Endpoint: `GET /ws?room={code}`. The room is checked *before* the upgrade: `400 invalid_room_code` / `404 room_not_found` are plain HTTP JSON errors.

**Origin:** with `ALLOWED_ORIGINS` set, the Origin must be in that list. Otherwise it must match the Host header. A missing Origin (non-browser clients) is allowed.

Envelope (both directions): `{ "type": string, "payload": object, "requestId"?: string }`. A client-sent `requestId` is echoed in the `error` it causes. These are mirrored as TypeScript types in `frontend/src/types/ws.ts`.

```ts
Song      = { videoId, title, artist, thumbnail, durationSeconds, kind: "song" | "video",
              artistId?: string /* first artist's YouTube Music channel ID, for links (Phase 12) */ }
QueueItem = { id, song: Song, addedBy: { publicId, nickname? } | null /* null = autoplay */,
              votes: number, votedByMe: boolean, addedByMe: boolean,
              isAutoplay: boolean, addedAt: string /* ISO */,
              byHost: boolean /* "Host pick" */, pinned: boolean /* "Pinned by host" */,
              imported: boolean /* from a playlist or mix import ("Playlist") */,
              /* Phase 20 vote-off, per viewer: */ removeVotes: number, removeNeeded: number,
              removeVotedByMe: boolean, canRemove: boolean /* own song, no other votes */,
              canVoteOff: boolean /* not own, not host pick, not pinned */ }
```

**Guest IDs are secret.** They work as credentials, since they carry a guest's votes and songs. Other clients only ever see `publicId`, the first 12 hex characters of `sha256(roomCode + ":" + guestId)`.

**Connection lifecycle:**
1. The first message must be `join_room`, within 10 s.
2. On join, the server sends `joined`, then a snapshot: `queue_updated`, `now_playing`, `host_status`.
3. The server pings every 54 s and closes connections that go silent for 60 s. The browser answers pings automatically, so no JS timers are needed.
4. Limits: 10 msg/s (burst 20) per connection, a 4 KB max message size, and 100 connections per room.

Client → server:
| type | payload | who | notes |
|---|---|---|---|
| `host_restart_song` | `{ currentItemId }` | host, mod | position → 0 for everyone |
| `host_clear_queue` | `{}` | host | autoplay holds until the next song or request |
| `host_set_moderator` | `{ publicId, moderator }` | host | then `role_updated` to that person, plus `roster_updated` |
| `host_set_accept_videos` | `{ accept }` | host | reflected in `queue_updated.acceptVideos` |
| `host_import_playlist` | `{ url }` | host | a playlist link or ID, **or a song link** (`watch?v=`, `youtu.be/`, also inside an `RD…` auto-mix): imports that song's mix (up to 50, the song first). Replies `import_done` or `error import_failed` / `invalid_playlist` |
| `host_play_now` | `{ itemId }` | host, co-host | Phase 13: start that queued song right away (the current one ends as if skipped; works for autoplay and pinned songs). `queue_updated` then `now_playing` |
| `host_play_song` | `{ videoId }` | host, co-host | Phase 15: play a song from the **Played** list right away (it becomes a Host pick; a queued copy is used if there is one). `item_not_found` if it isn't in the list, `already_playing`. `queue_updated` then `now_playing` |
| `host_like_song` | `{ videoId, like }` | **the `/host` tab only** (not co-host/moderators) | Phase 12: like / clear the like on the connected YouTube Music account. Replies `like_status` or `error like_failed`. Kept as an alias of `host_rate_song` |
| `host_rate_song` | `{ videoId, rating: "like"\|"dislike"\|"none" }` | **the `/host` tab only** | Phase 19: rate on the connected account. **Dislike** also acts locally right away: the song goes on the room's `Disliked` list (never picked by autoplay again, `AutoplayExclude` + `AddAutoplay`), unvoted autoplay copies leave the queue, and it's skipped if playing. `none` takes it off the list |
| `host_set_autoplay_style` | `{ style: "familiar"\|"discover"\|"deepcuts"\|"party"\|"chill" }` | host, co-host | Phase 19: `room.SetAutoplayStyle` drops queued autoplay songs nobody voted for or pinned and refills right away. Unknown style → `invalid_message` |
| `host_set_host_audio` | `{ on }` | host, co-host | Phase 19: Host Audio Mode (`queue_updated.hostAudioOnly`) |
| `host_playback` | `{ itemId, state: "playing"\|"paused", positionMs }` | host | the shared timeline. Sent on every state change plus a 5 s heartbeat; rebroadcast only if more than 750 ms off the prediction |
| `join_room` | `{ guestId, nickname?, hostToken? }` | all | `guestId`: 8–64 chars `[A-Za-z0-9-]`. Nickname is trimmed, control characters removed, max 24 chars. |
| `add_song` | `{ song: Song }` | all | Song is validated: 11-char id, title and artist ≤ 200 chars, 1–600 s, https thumbnail from ytimg/googleusercontent/ggpht |
| `toggle_vote` | `{ itemId }` | all | allowed while locked. Turning it on drops this guest's remove vote |
| `remove_own_song` | `{ itemId }` | all | Phase 20: the adder removes their song while nobody else voted for it; else `cannot_remove` |
| `toggle_remove_vote` | `{ itemId }` | all | Phase 20: vote-off on/off (drops the upvote). `cannot_remove` for host picks, pinned songs and your own song. Reaching `removeNeeded` removes it, sends the adder `error song_voted_off`, and blocks guests from re-adding it for 30 min (`voted_off`) |
| `song_error` | `{ itemId, errorCode }` | host | skips the song; its adder gets `error song_unplayable` |
| `host_pop_next` | `{ currentItemId }` (`""` if nothing is playing) | host | send on ENDED. **Idempotent:** ignored unless it matches what's playing, and the host then gets a resync `now_playing` |
| `host_skip` | `{ currentItemId }` | host | same guard |
| `host_remove_song` | `{ itemId }` | host | |
| `host_pause` / `host_resume` | `{}` | host | also send when the host pauses inside the iframe |
| `host_ban_guest` | `{ publicId }` | host | |
| `host_lock_queue` | `{ locked }` | host | |
| `host_close_room` | `{}` | host | deletes the room |
| `host_move_song` | `{ itemId, toIndex }` | host | drag-and-drop: pins the song at `toIndex` (clamped); a colliding pin moves down one |
| `host_unpin_song` | `{ itemId }` | host | back to vote order |
| `host_set_song_limit` | `{ limit }` | host | 0 (∞), 1, 2, 3, 5 or 10; anything else → `invalid_message` |

Server → client:
| type | payload | when |
|---|---|---|
| `joined` | `{ role: "host"\|"cohost"\|"moderator"\|"guest", publicId, code }` | first message after a successful join |
| `queue_updated` | `{ queue: QueueItem[], locked, songLimit /* 0 = ∞ */, acceptVideos, autoplayStyle, hostAudioOnly }` | snapshot, and after every queue change (personalized per client) |
| `person_joined` | `{ nickname?, role }` | Phase 19: **to the host's `/host` tab only** (never broadcast; co-hosts and guests never get it) when someone joins whose public ID has no other open tab and didn't leave in the last `JoinQuietPeriod` (2 min), so refreshes and reconnects stay quiet (`RoomHub.announceArrival`, `lastSeen` pruned on every join). The host page shows a toast |
| `now_playing` | `{ item: QueueItem \| null, paused, positionMs, serverTime }` (position at serverTime; guests anchor it to their own clock on receipt) | snapshot, and after every play-state change |
| `host_status` | `{ connected }` | snapshot. A disconnect is only announced after `HOST_GRACE` (3 s), so a refresh doesn't flash the banner |
| `room_closed` | `{ reason: "closed_by_host" \| "expired" }` | then the server closes the connection with 4004 |
| `roster_updated` | `{ users: [{ publicId, nickname?, role: "host"\|"cohost"\|"moderator"\|"guest" }] }` | on join, leave, role change and ban. One entry per person (tabs merged), sorted host, co-host, moderators, then by name |
| `role_updated` | `{ role }` | to every tab of the person whose role changed |
| `import_done` | `{ title, added, skipped }` | to the host after a playlist import |
| `history_updated` | `{ items: [{ id, song, addedBy, isAutoplay, byHost, imported, playedAt }] }` | Phase 15: the **Played** list, oldest first (max 50, `room.HistoryMax`): songs that ended or were skipped (not failed ones). Sent on join and to everyone when a song ends (`broadcastHistory`); the same for every viewer. `add_song` also accepts a song from this list when the search catalog forgot it |
| `like_status` | `{ videoId, liked, disliked, available, expired? }` (Phase 19: `disliked`; YouTube's read API never reports dislikes, so it also comes from the room's `Disliked` list) | to the `/host` tab: on join, on each new song and after `host_like_song`. `available:false` = no account connected (hide the heart); `expired:true` = the saved YouTube Music login was rejected (the host gets a "reconnect" toast) |
| `error` | `{ code, message, requestId? }` | |

When the queue changes, `queue_updated` is sent **before** `now_playing`.

Error codes:
- **Connection:** `invalid_message`, `not_joined`, `already_joined`, `invalid_host_token`, `host_replaced`, `banned`, `room_full`, `room_not_found`, `rate_limited`, `internal_error`
- **Permissions:** `not_host`
- **Queue:** `queue_locked`, `cap_reached`, `already_playing`, `already_voted`, `item_not_found`, `invalid_song`, `cannot_remove`, `voted_off` (Phase 20)
- **Playback:** `song_unplayable`
- **Notices:** `song_voted_off` (Phase 20, to the adder's tabs)

**Close codes.** **4xxx means terminal: don't auto-reconnect.**
- 4001 banned
- 4002 host_replaced
- 4003 invalid_host_token
- 4004 room_closed
- 4005 room_full
- 4006 room_not_found
- 4007 protocol error

Any other close code means **reconnect with backoff**:
- 1000 or 1006 (network)
- 1001 (server restarting)
- 1012 / 1013 (overloaded or too slow)

**Server internals:**
- **One actor goroutine per loaded room** (`hub.RoomHub`) applies messages serially. The pure rules live in `internal/room/rules.go`.
- **Persistence is write-behind:** the latest snapshot goes to Mongo `ReplaceOne` with no upsert, so if the document is gone, the room is treated as expired.
- **Unloading:** a room leaves memory after `ROOM_IDLE_UNLOAD` with no clients, and is reloaded from Mongo on the next join.
- **Autoplay:** when the queue empties, radio is fetched in the background, seeded with the current song (or the last one played). It adds up to `AUTOPLAY_BATCH` items, skipping anything queued, playing, in `recentlyPlayed` (the last 150) or disliked by the host. If nothing is playing, the first autoplay item starts immediately. A failure or an empty result waits 30 s before retrying.

## Search service API (internal, port 8000 in the container)
Only the Go backend calls it. Every response is JSON.
- `GET /health` → `{"status":"ok","personalized":bool}` (liveness; does not call YouTube; `personalized` = an account is connected)
- `GET /search?q=&limit=` → `Song[]`. YouTube Music `songs` filter; `limit` defaults to 20, range 1–50.
- `GET /playlist?id=&limit=` → `{ title, songs: Song[], total }` for a public playlist (`VL` prefix accepted; up to 500 tracks). Errors: `400 invalid_playlist`, `404 playlist_unavailable` (private, missing, or an auto-generated mix).
- `GET /radio?videoId=&limit=&videos=` → `Song[]`. `get_watch_playlist(radio=True)` with the seed track excluded; `limit` defaults to 10, range 1–50; songs first, videos capped at a fifth (none with `videos=false`).
- `GET /mix?videoId=&limit=` (Phase 11) → `{ title: "Mix – <song>", songs, total }`: the song's radio with the song first (limit 1–100, default 50). Errors `400 invalid_video_id`, `404 mix_unavailable`.
- `POST /history {videoId}` → `{added: true}`: adds the song to the connected account's YouTube Music watch history (`get_song` then `add_history_item` on the same signed-in client; YouTube answers 204). `409 not_connected` / `login_expired`, `502` if YouTube refuses.
  - **Backend side:** `hub.Options.History` (`search.Client.AddHistory`). `RoomHub.maybeListened` runs on each host timeline report. It records the current song **once per queue item**, after it played `HistoryMinPlay` (30 s, or half of a shorter song; quick skips don't count), and **only autoplay songs and the host's/co-host's own picks and imports** (`IsAutoplay || ByHost`): guests' requests never shape the owner's recommendations. It runs in the background; with no working login it's a silent debug log.
  - **Verified** against the owner's real account (the song shows at the top of `get_history()`).
- `GET /likestatus?videoId=` → `{liked, disliked}` / `POST /rate {videoId, rating: LIKE|DISLIKE|INDIFFERENT}` (Phase 12, DISLIKE in Phase 19): the connected account's rating (`get_watch_playlist(limit=1).likeStatus` / `rate_song`). `409 not_connected` without an account, `400 invalid_rating`. **Verified on the real account:** a DISLIKE is applied (YouTube answers "Got it, we'll tune your recommendations"), but `likeStatus` never reads back as DISLIKE (always INDIFFERENT), hence the room-side list.
- `GET /account` (Phase 13) → `{connected, valid}`: is an account connected and does YouTube still accept its login (`get_account_info` **and** reading one liked song: a half-dead login still passes account info but gets signed-out library pages), cached 5 min. `party.sh` warns at start when `valid:false`.
- **Copied logins die fast in a normal Chrome window** (Chrome rotates the session cookies within minutes; YouTube then serves signed-out pages: no personal mixes on home, `singleColumnBrowseResultsRenderer` library pages, history errors). `connect-ytmusic.sh` therefore tells the owner to copy the headers from an **Incognito window and close it afterwards** (without signing out).
- **Expired login (Phase 13):** `is_auth_error()` (YouTube HTTP 401/403, or the signed-out page layout `singleColumnBrowseResultsRenderer`) turns signed-in failures into **`409 login_expired`** on `/rate`, `/likestatus`, `/foryou`; the backend treats it like "not connected" (song radio, heart hidden) and logs it.
- `GET /lyrics?videoId=&title=&artist=&duration=` (Phase 13) → `{source: "ytmusic"|"lrclib", synced, lines: [{startMs, text}], text}`; `404 no_lyrics`. Order: YouTube Music timed (`get_watch_playlist(...).lyrics` → `get_lyrics(browseId, timestamps=True)`, signed in if possible) → **LRCLIB** timed (`lrclib.net/api/get`, then `/api/search`; LRC parsed by `app/lyrics.py`; generic `Synthicate/1.0` User-Agent, only title/first artist/length are sent) → YouTube Music plain → LRCLIB plain. Cached per video 6 h (misses 30 min, 300 entries); simultaneous requests for one video share a single lookup (`_lyrics_inflight`).
- **Never call mobile-mode ytmusicapi methods on the search clients.** `get_lyrics(timestamps=True)` uses `as_mobile()`, which rewrites the client's `context` in place and is **not thread-safe**: overlapping calls left the shared client stuck as `ANDROID_MUSIC`, and every `/search` then returned `[]` ("No songs found"). So timed lyrics run only on a dedicated **anonymous** `app.state.lyrics_ytm` (a signed-in client gets HTTP 400 in mobile mode), one at a time behind `_mobile_lock` (`_timed_lyrics`). Safety net: `remember_web_client` saves each client's web context at startup and `ensure_web_client` (run by every client getter) restores it and logs a warning if it ever changed. The backend never caches an empty search result.
- `GET /foryou?limit=&exclude=id,id&videos=&style=` (Phase 11, styles in Phase 19) → `Song[]`, never the `exclude` IDs (`max_length` 9600: queued + last **150** played + dislikes). `400 invalid_style`; `409 not_connected` for the account styles without an account, `409 login_expired` when the login stopped working and there's no last known pool.
  - **Styles** (`STYLES`, one pool per style cached 30 min in `_style_cache`, the last pool kept if a refresh fails):
    - `familiar` (default): see "Account-personalized autoplay"; the pool is now **blended** (`blend`: likes, history and familiar-mix tracks take turns, so 500 likes don't drown the rest) and each request starts at a random point.
    - `discover`: the account's Discover / New Release mixes + radio of 4 random liked songs, minus anything in its likes or history.
    - `deepcuts`: album tracks (`get_artist` → 2 random albums → `get_album`) by 6 of the 15 artists most present in likes and history, minus the artists' top songs and the account's likes (album art carried to the tracks).
    - `party` / `chill`: YouTube Music's public mood playlists ("Party"/"Energize", "Chill"/"Focus", `get_mood_categories` → `get_mood_playlists` → 5 random playlists) on the **anonymous** client, so they work **without an account**; songs by artists the account knows come first. Unavailable tracks and unknown types are dropped.
  - **Variety for every style:** `spread_artists` picks in passes: at most 2 per artist and never the same artist back to back, then without the cap, and only a tiny pool may repeat back to back. Real account (2026-11-26): 9–10 artists per batch of 10, none back to back.
  - The backend sends the room's style (`hub.ForYou(..., style)`); for `party` / `chill` it uses For You even while "not connected" (`room.StyleNeedsAccount`).
- `YTM_AUTH_FILE` (env): a `ytmusicapi browser` headers file. When set and valid, a signed-in client is used first for radio, playlist, mix and foryou.
- Every `Song` has a `videoId`, a known `durationSeconds` of at most 600, and is unique by `videoId`. Thumbnails are upscaled to 544px when the URL is a Google image URL.
- Errors: `{"error":{"code","message"}}`.
  - `400` with code `empty_query`, `query_too_long` (more than 200 chars), `invalid_video_id`, or `invalid_request`
  - `502 upstream_error`, `504 upstream_timeout` (`SEARCH_TIMEOUT_SECONDS`, default 8), `500 internal_error`
- Env: see `search-service/.env.example`. No secrets; ytmusicapi runs unauthenticated.

## Backend REST API (Go, port 8080)
Errors use the same shape as the search service: `{"error":{"code","message"}}`. Unknown routes return `404 not_found` and wrong methods `405 method_not_allowed`.

| Route | Success | Errors |
|---|---|---|
| `GET /api/session` | `200 {code}` of the active party | `404 no_session` |
| `POST /api/session/host` | `200 {code, hostToken}`: creates the party or takes it over (new token). Not rate-limited | `403 forbidden` via the tunnel in party mode |
| `GET /api/config` | `200 {"publicUrl": "<PUBLIC_URL or empty>", "canCreateRoom": bool}` | — |
| `GET /api/health` | `200 {"status":"ok","mongo":"ok"}` | `503 {"status":"degraded","mongo":"down"}` |
| `POST /api/rooms` | `201 {code, hostToken, expiresAt}` | `429 rate_limited` (3 burst, then 1 per 10 s per IP; `Retry-After` header), `500 internal_error` |
| `GET /api/rooms/{code}` | `200 {code, locked, createdAt, expiresAt}` (code is case-insensitive) | `400 invalid_room_code`, `404 room_not_found` (also when past `expiresAt`) |
| `GET /api/lyrics?videoId=&title=&artist=&duration=` | `200` the search service's lyrics JSON (Phase 13). Title/artist/length come from the server's catalog when it knows the song, else the (clipped) query | `400 invalid_video_id`, `404 no_lyrics`, `429 rate_limited` (6 burst, then 1 per 2 s per IP) |
| `GET /api/presence` | `200 {state: "playing"\|"paused"\|"idle", title, artist, art, kind, videoId, positionMs, durationSeconds, publicUrl}` for the Discord status (Phase 14). Live timeline from the room actor (`Sessions.Presence`, `cmdPresence`); an unloaded room reports "paused" | `403 forbidden` through the tunnel (this PC only) |
| `GET /api/search?q=` | `200 Song[]` (cached 2 min by lowercased query) | `400 empty_query` / `query_too_long`, `429 rate_limited` (10 burst, then 2/s per IP), `502 search_unavailable`, `504 search_timeout` |

- **Host token:** 32 random bytes, base64url. Only its SHA-256 hex is stored (`hostTokenHash`). Compare with `room.VerifyToken`, which runs in constant time.
- **Client IP for rate limits:** `CF-Connecting-IP` → `X-Real-IP` → first `X-Forwarded-For` → `RemoteAddr`. The backend must only be reachable through Nginx/cloudflared, never exposed directly.
- **Mongo `rooms` collection:** unique index `roomCode_unique`, TTL index `expiresAt_ttl` (`expireAfterSeconds: 0`). `Repository.Touch` pushes `expiresAt` to now + `ROOM_TTL` on activity.

### Backend env (`backend/.env.example`)
| Var | Default |
|---|---|
| `PORT` | `8080` |
| `MONGO_URI` | **required** (Atlas `mongodb+srv://`; the URI is never logged) |
| `MONGO_DB` | `synthicate` |
| `SEARCH_SERVICE_URL` | `http://localhost:8001` |
| `SEARCH_TIMEOUT` | `10s` |
| `SEARCH_CACHE_TTL` | `2m` |
| `SEARCH_CACHE_MAX` | `500` |
| `ROOM_TTL` | `12h` |
| `LOG_LEVEL` | `info` |
| `ALLOWED_ORIGINS` | empty (same-host check). Comma list, for example `http://localhost:5173` for Vite dev |
| `HOST_GRACE` | `3s` |
| `ROOM_IDLE_UNLOAD` | `2m` |
| `MAX_CLIENTS_PER_ROOM` | `100` |
| `AUTOPLAY_TARGET` | `10` (songs kept queued by autoplay radio) |
| `AUTOPLAY_SOURCE` | `auto` (the connected account's picks via `/foryou`, else song radio) or `radio` |
| `COHOST_NICKNAME` | empty (off). A guest joining with this nickname becomes co-host (full host powers, shown as "Host"). Keep it out of git |
| `CATALOG_ENFORCE` | `true`. `add_song` only accepts YouTube Music songs the server returned from search or radio. The e2e stack sets it to `0` for its fake-ID test |
| `STATIC_DIR` | empty (API only). Party mode: path to `frontend/dist`. Served with an SPA fallback; `assets/*` is cached immutable |
| `PUBLIC_URL` | empty. Party mode: the quick-tunnel URL, exposed via `GET /api/config` for the QR code |
| `BIND_ADDR` | empty (all interfaces). Party mode: `127.0.0.1`, so only this PC and the tunnel reach the backend and forwarded-IP headers can't be spoofed from the LAN |
| `HOST_ONLY_ROOMS` | off. Party mode: on. Requests carrying proxy/tunnel headers get `403 forbidden` on `POST /api/rooms`, and `/api/config` reports `canCreateRoom:false` so the landing page hides "Start a party" for them |

`cmd/server` loads `backend/.env` when it exists. Real env vars win over the file, and `${VAR}` references in it are expanded.

**Never read or print `backend/.env`.** It holds the real Atlas credentials.

## Frontend (`frontend/`, Phase 4)
- **Toolchain:** Vite 8 + React 19 + TypeScript 7 + Tailwind v4 (`@tailwindcss/vite`, theme tokens in `src/index.css`) + Zustand 5. The template's lint is **oxlint** (not ESLint); tests are **vitest** (`src/**/*.test.ts`, pure logic only).
- **Routes:** `/` Guest view (single-room auto-join), `/host` Host stream canvas (auto-start). The old `/host/:code` and `/join/:code` redirect.
- **Listen-along** (`components/guest/ListenPlayer.tsx`, `lib/sync.ts`):
  - It loads at the expected second and checks every 2 s, seeking if it's more than 1.5 s off. Pause follows the host.
  - The ad heuristic: the player says PLAYING but its position doesn't move.
  - On a blocked autoplay it shows "Tap to start listening".
  - The player stays visible (≥ 200×200 px, per YouTube's terms).
  - Host: the player is the master. It auto-starts; if Chrome blocks sound it plays muted with a **"Click anywhere for sound"** banner. After a refresh it resumes at the server's position. Shared player code lives in `components/player.ts`.
- **Player robustness (fixes after Phase 9):**
  - **Slider at 0 = mute** (`isSilent()` in `lib/prefs.ts`). YouTube's player brings back its last audible volume when `unMute()` runs after `setVolume(0)`, so both players call `mute()` when the level is 0. The host's blocked-sound check uses the same rule, so a 0 slider isn't mistaken for blocked sound.
  - YouTube's player remembers its own volume and mute (in youtube.com storage) and re-applies them when a new video loads. Both players therefore re-apply this device's saved volume and mute **on every PLAYING**, not just before loading. The host skips this while the sound banner is up.
  - A guest's new track that hasn't started gets `play()` retried 3× every 2.5 s before the "Tap to start listening" bar appears. Players stuck at UNSTARTED or CUED are nudged by the sync loop. The player re-syncs when the window becomes visible again.
  - The tap prompt is a bar, so YouTube's own play button stays tappable.
- **Per-device prefs** (`lib/prefs.ts`): listen on/off, volume, QR shown. Saved in localStorage, never sent.
- **Layout:**
  - `src/types/ws.ts` mirrors the WS contract
  - `src/i18n/en.ts` holds **every** UI string
  - `src/lib/` has `api.ts` (REST), `socket.ts` (`RoomSocket`), `identity.ts` (guestId/nickname/host tokens), `playback.ts` (pure Host decisions), `format.ts`
  - `src/stores/roomStore.ts` (Zustand + pure `applyServerMessage` reducer), `src/hooks/useRoomConnection.ts`
  - `src/components/` (`common.tsx`, `icons.tsx` with inline SVGs, so no emoji or icon fonts on the stream, `ErrorBoundary.tsx`, `host/*`), `src/pages/*`
- **Identity:**
  - The guest ID comes from `crypto.randomUUID`, falling back to `getRandomValues`, because LAN `http://` isn't a secure context.
  - Host tokens are stored **per room** (`dj.hostToken.<CODE>`) and cleared when the room ends. All localStorage access is guarded and falls back to memory.
- **`RoomSocket`:**
  - Checks `GET /api/rooms/{code}` first (404 → "Room not found"), then joins on open.
  - 4xxx close codes are terminal. Anything else reconnects with backoff of 0.5 s ×2 up to a 10 s cap, with jitter, and re-checks the room every 5 failures.
  - `send()` returns null while offline: nothing is queued.
- **Host playback** (`HostPlayer` + `lib/playback.ts`):
  - The **Start party** click unlocks audio.
  - After a refresh mid-song it auto-resumes, or shows "Tap to resume" if it isn't playing unmuted within 3 s.
  - ENDED → `host_pop_next{currentItemId}`. Any `onError` → `song_error`. When idle with songs waiting → `host_pop_next{""}`.
  - Pauses it didn't request → `host_pause`; resuming inside the iframe → `host_resume`.
  - Player calls are wrapped (`SafePlayer`), and `onReady` from a detached iframe is ignored (React StrictMode double mount).
- **Guest view** (`pages/JoinPage.tsx`, `components/guest/*`, `hooks/useSongSearch.ts`, `lib/guest.ts`):
  - **Nickname:** an optional step on the first visit (Skip = anonymous); change it from the header, which reconnects.
  - **Search:** debounced 350 ms, min 2 characters, stale requests aborted, cached per query.
  - **Search result button:** Add / In queue · Vote / Voted / Playing now / Videos off, plus a locked "Playlist" for the importer of an imported song. It's disabled with a reason at the song limit or when the queue is locked; voting is never blocked.
  - **Queue:** big vote toggles, with "You" and a highlight on your own songs.
  - **Banners:** host away (after the server's grace) and queue locked.
  - **Pending state:** a button stays pending until the next `queue_updated` or the error with its `requestId`, derived without effects.
  - **Layout:** phones get one column, and search results temporarily replace the queue. At ≥1024 px it's two columns (search | queue).
  - **Mobile:** 16 px inputs (no iOS zoom), safe-area padding, tap targets ≥ 44 px.
- **Host queue control (Phase 7):** while controls are visible (`H`), Up next is the full drag-and-drop list (`components/host/SortableQueue.tsx`, `@dnd-kit`), updated optimistically via `lib/queueOrder.ts` until the server echo, with votes, Unpin, remove and ban per row. **Add song** (`A`) opens `AddSongDrawer` (the guest search components, never blocked). In clean mode the queue is read-only (vote counts, no buttons).
- **Phase 12 additions:**
  - **Name: Synthicate** (was DemocraJam). Docker `synthicate-search`, containers `syn-*-{party,dev,e2e}`, DB `synthicate`, volume `synthicate-mongo`, Go module `github.com/Erickln/Synthicate/backend`. Browser keys are `syn.*`; `lib/storage.ts` migrates old `dj.*` values on first read (guests keep identity and prefs).
  - **Top row:** logo · connection · **party link chip** (`PartyLinkChip`: link, Copy `ctl-copy-url`, and for the host QR `ctl-qr`; these left the controls panel) · GitHub **Open source** button (`t.repoUrl`) · (host) Add song.
  - **Resizable split** (`components/ui/SplitPane.tsx`, `lib/split.ts`): drag the wall between the columns (arrow keys; double-click resets), 30–75 %, remembered per device (`syn.split.host` / `syn.split.guest`); host from 768 px, guests from 1024 px, stacked below. Host tuned for 1050×900 and **1720×1440** (half of a 3440×1440 ultra-wide).
  - **Links:** titles → YouTube Music (`watch?v=`), official videos → YouTube; artists → their YouTube Music channel (`artistId`), else a search (`lib/links.ts`, `components/ui/SongLink.tsx`). Hero, queue rows, search results; new tab.
  - **Tooltips** (`components/ui/Tip.tsx`, portal, never clipped) on Song/Video, Autoplay, Playlist, Host pick, Pinned and role badges (`t.tips`).
  - **Host Like** (`components/host/LikeButton.tsx`): heart next to the volume, shown only when `like_status.available` for the current song.
  - **Volume:** SVG −/+ (centered), bigger controls-panel buttons (`min-h-12`, `text-base`); the host panel's 3-column grid.
  - **Secret animations** (`src/effects/`): **off by default; 10 quick clicks on the logo (within 4 s, `effects/unlock.ts`) toggle them on this device** (`syn.effects`). Not mentioned in the README on purpose.
    - `EffectsLayer` (full-screen, click-through canvas + DOM ghosts) diffs successive `queue_updated` snapshots (`effects/diff.ts`, max 12 per update): a vote → **fireworks**, a new requested song → **sparkles**, a song gone and not now playing (checked 350 ms later) → **burn** at its last position. Same snapshots on every screen, so everyone sees everyone's actions.
    - Modular: `EffectSet` (`effects/types.ts`) + `effects/registry.ts`; sets `festival` (default) and `subtle` (also for reduced motion). A ✨ menu (only once unlocked) picks the set and intensity 0.5/1/1.5×. `FxEngine` runs requestAnimationFrame only while particles live.
  - **First-song tutorial** (`components/guest/FirstSongTip.tsx`): a guest's first visit (`syn.tutorial.addSong` unset), the search box jiggles with an "Add your first song" bubble; ✕ or the first add ends it for good. Not for moderators/co-hosts.
- **Phase 13 additions:**
  - **Play now** (host, co-host): a ▶ button in each host queue row's hover actions (Play now · Unpin · Remove · Ban), "Play now" in the co-host's row actions on the guest page.
  - **Steady hero height:** the title box always takes 2 lines (`h-[2lh]`), and the details are fixed rows (artist, one non-wrapping meta line, a badges row), so Now Playing doesn't change height between songs (host and guests; checked in e2e).
  - **Host hero:** title on the left, artist + Song/Video tag + "Requested by" + votes + badges + the **Like heart** on the right (`NowPlayingInfo size="md"`, `aside`; wraps below when narrow). The heart left the volume row (whose number is the volume level).
  - **Host search** (`components/host/HostSearchBox.tsx`) replaces the Add song button and drawer: one box in the controls panel, "Search songs, or paste a playlist / song link". Words → guest-style results in a panel that opens **above** the box (over the player); a YouTube link or playlist ID (`looksLikeImport`, `lib/lyrics.ts`) → **Import**. `A` focuses it, Esc clears it.
  - **Lyrics** (`components/LyricsDock.tsx`, host and guests): a Lyrics button above the queue toggles a panel at the top of the right column. Modes **All lyrics** (current line highlighted and kept centered) and **Current line** (big current line, previous/next faded); plain lyrics → All only. Timing from the shared timeline (`timelinePosition`, `currentLineIndex`). Drag the bottom edge to resize (15–80 % of the column; double-click resets; arrows). Open/mode/size per device (`syn.lyrics.*`). Source label (YouTube Music / LRCLIB).
  - **Tooltips** (`Tip attach`, no wrapper element) on the column wall, the Like heart, Play now and the lyrics controls.
- **Phase 15 additions:**
  - **Crossfade** (per device, **Off by default**, `syn.crossfade`, `hooks/useCrossfade.ts`): a "⇄ Crossfade" slider in its own row under the volume (0–12 s; all the way left = Off, which unmounts the second player; `crossfade-slider`, `crossfade-value`). Pure math in `lib/crossfade.ts` (equal-power `fadeGains`, `fadeFor` never more than half a song, `shouldStartNext`, `transitionFade`, `endedOnTime`). **Two YouTube players** per screen (`components/useDecks.ts` + `DeckView.tsx`): the second deck is mounted only while crossfade is on (or still holds a song). On a song change while the old one plays, the active deck hands over (`crossfade(ms)`); the new song fades in and the old one fades out once the new one reports PLAYING (`activePlaying`), with a video cross-dissolve; if it never starts within 4 s (phones that play one video at a time), it cuts. Only the active deck reports, follows the timeline and gets events (`isCurrent`).
    - **Host:** asks for the next song (`host_pop_next`) X s before the end when a song is waiting (`EARLY_CHECK_MS` 250), so the party changes song early and the old one fades out over X. Skip / Play now / remove: a 1 s fade. Off: one player, unchanged behaviour.
    - **Guests:** on a song change the old song fades out over the guest's own X, but only as long as it keeps going; the host decides when songs change, so with the host's crossfade Off a guest just gets a 2 s fade-in.
    - DOM: `[data-testid=player-deck][data-deck][data-active][data-ready]`, `data-fading` / `data-crossfade` on `player` and `listen-player`.
  - **Skip no longer pauses the party:** replacing a playing video makes YouTube report PAUSED for the outgoing one; the host used to send that as a pause of the new song. `reactToState(state, starting)` ignores PAUSED until the new song reports PLAYING.
  - **Mouse wheel volume:** over `VolumeControl`, each notch is ±2 (`lib/volume.ts` `wheelVolume`, `wheelPixels`; trackpad deltas add up), with a non-passive listener so the page doesn't scroll.
  - **Played list** (`components/ui/PlayedList.tsx`, host and guests): "Played (N)" above the queue, collapsed by default (`syn.played.open`), newest at the bottom; each row has **Add again** (a normal request: lock and per-person limit apply; "In queue" / "Playing" when it already is) and, for host/co-host, **Play now** (`host_play_song`). Hidden in clean-stream mode.
  - **Thumbnails never break:** `<Art>` (`components/ui/Art.tsx`, `lib/art.ts`) tries the stored link, then `https://i.ytimg.com/vi/<id>/hqdefault.jpg`, then a ♪ tile; `referrerPolicy="no-referrer"`. Used in search results, queue, Played, the backdrop (`<Backdrop videoId>`) and effect ghosts. The search service rewrites signed `i.ytimg.com/...?sqp=…&rs=…` links (they expire) to the stable `hqdefault.jpg` (`app/ytm.py` `stable_ytimg`).
- **UI redesign (Phase 10), PC first:**
  - **Theme** (`src/index.css`): dark glass. Translucent surface tokens, `glass` / `glass-strong` utilities (backdrop blur), a pink→violet `bg-accent-grad`, and `<Backdrop>` (`components/ui/overlay.tsx`): the current song's art, blurred, behind the whole page. `lib/format.ts` `largeArt()` asks for bigger art.
  - **Shared pieces** (`components/ui/`): `Hero.tsx` (`NowPlayingInfo`, `HeroArt`), `queue.tsx` (`QueueRow`, `VoteButton`, `ItemBadges`), `overlay.tsx` (`BarButton`, `Backdrop`). **Autoplay rows** carry a radio icon and are **dimmed while at 0 votes** (`data-dim`). The **volume control** (`VolumeControl large`, full-width row in the hero) has mute, **− / +** buttons (steps of 5, `lib/volume.ts`), a thick slider and the level number; the slider at 0 mutes.
  - **Split screen (after Phase 10):** two columns on both pages.
    - **Left:** Now Playing (hero, art or player, info, big volume), then the inline **controls panel** (`components/ControlsPanel.tsx`): Skip, Pause, Restart, Lock, Clear queue, Show QR, Copy link, End party, Songs per person, Accept music videos, playlist import. Host buttons are `ctl-*`; a moderator gets the same panel with only Skip, Pause, Restart, Lock and Songs per person (`mod-*`).
    - **Right:** a vertical flex column. The queue has `flex-1` and scrolls inside, and the **people panel** (`PeoplePanel` in `components/PeopleList.tsx`) sits at the bottom. **Hide/Show** collapses it to its header (remembered per device, `dj.peopleCollapsed`), and the queue grows into the freed space.
    - **Host** (`pages/HostPage.tsx`) is sized for the **half-width ~10.5:9 window**. At 1050×900 every control is visible without scrolling (the host's controls panel hides its heading to make room for the big volume row). Row actions (Unpin, Remove, Ban) appear on hover as an overlay so titles keep the room. The QR card, when shown, sits at the top of the right column. `H` (clean stream) hides the toolbar, the controls panel and the row buttons.
    - **Guest:** at ≥1024 px the right column is sticky and screen-tall. On phones everything stacks.
- **Host shortcuts:** `A` add song · `S` skip · `R` restart · `P` pause/resume · `L` lock · `Q` show/hide QR · `H` clean stream (hides the toolbar, controls and row buttons). Ignored while typing or while the add-song drawer or a dialog is open.
- **Env** (`frontend/.env.example`): `VITE_BACKEND_URL` (dev proxy target), and `VITE_PUBLIC_URL` (base URL for the QR/join link, e.g. the tunnel URL; empty = page origin).
- **e2e hook:** in dev builds only, `window.__synHost` exposes `seekNearEnd()` and `lastState()` so `frontend/e2e/host.e2e.mjs` can trigger a real ENDED event. Vite strips it from production builds (verified: absent from `dist`).
- **Phone test (manual):**
  - **Same Wi-Fi:** WSL2 needs mirrored networking (`networkingMode=mirrored` in `.wslconfig`) or a `netsh interface portproxy` rule. Then run `VITE_PUBLIC_URL=http://<PC-LAN-IP>:5173 ./scripts/dev.sh` so the QR code points there.
  - **Any network:** run `cloudflared tunnel --url http://localhost:5173` in a second terminal (a temporary public URL, no account). Set `VITE_PUBLIC_URL` to that URL. Vite already allows `*.trycloudflare.com` hosts (`VITE_ALLOWED_HOSTS` adds more).
- **Not automatable:** ad-free playback (needs the owner's Premium session) and how the stream looks on Discord. Those stay manual.
- **Dev proxy:** Vite keeps the Host header, so the backend's same-host Origin check passes without `ALLOWED_ORIGINS`.

## Discord Rich Presence (Phase 14)
- **Owner setup:** a Discord application ("Synthicate") and its Application ID in `party.local.env` as `DISCORD_CLIENT_ID` (public ID, not a secret). Without it, `party.sh` says "Discord status: off".
- **`backend/cmd/presence`** (no new deps; `internal/presence`): talks to the **local Discord desktop app** over its IPC: frames `[op uint32 LE][len uint32 LE][json]`, handshake `{v:1, client_id}` → `READY`, then `SET_ACTIVITY {pid, activity}` (no activity = clear). Windows: named pipe `\\.\pipe\discord-ipc-0..9` (`dial_windows.go`, `os.OpenFile`); Unix: `discord-ipc-N` under `$XDG_RUNTIME_DIR`/`$TMPDIR`/`/tmp` incl. Flatpak/Snap paths. Replies are awaited with a timeout (Windows pipes have no deadlines); PING is answered; if Discord rejects `activity.type` (Listening = 2) it retries without it. Reconnects every 15 s; clears the status on exit.
  - Modes: `direct` (polls `GET /api/presence` every 3 s), `feed` (polls and prints JSON lines on change + every 30 s), `discord` (reads those lines on stdin; EOF ends it and clears the status).
  - `ActivityFor(snapshot)` (pure, tested): playing → details = title, state = "by Artist", time bar (start = now − position, end = start + duration), large image = album art (https only), large text "Title — Artist", small image = `<publicUrl>/presence-logo.png` (served from `frontend/public`, fetched by Discord via the tunnel), button **Join the party** (https public link only); paused → "Paused · by Artist", no bar; idle → "Waiting for the next song" / "Synthicate party" + badge + Join; offline (party unreachable ~10 s) → cleared. Text is clamped to Discord's 2–128 chars. Only real changes (or a seek, 3 s buckets) are re-sent.
- **`party.sh`** detects the platform (`OS_KIND`: `wsl` via `/proc/sys/kernel/osrelease`, `macos`, `windows` = Git Bash/MSYS via `uname -s`, else `linux`) and builds/starts the helper only when `DISCORD_CLIENT_ID` is set:
  - **WSL** (Discord on Windows): builds `bin/presence` and `bin/presence.exe` (`GOOS=windows`), checks the pipe via `powershell.exe Test-Path` (warns "start Discord"), then `bin/presence -mode feed > .party/presence.fifo` and `bin/presence.exe -mode discord < .party/presence.fifo` (the Windows side never needs to reach WSL over the network).
  - **Linux / macOS**: `bin/presence -mode direct`; **Windows**: `bin/presence.exe -mode direct`.
  - PIDs in `.party/presence.pids`; stopped first on Ctrl-C (feeder first, so the Windows side reads EOF and clears the status), and cleaned up as leftovers on the next start. Log: `.party/presence.log`.
  - Verified on WSL against the real Discord (with a fake ID it answers "Invalid Client ID": the pipe path works; Ctrl-C leaves no helper on either side).

## Windows app (Phase 16)
- **`scripts/build-exe.sh`** (run in WSL) builds `<SYN_EXE_DIR>\Synthicate` (the owner's is `C:\Apps`, saved in gitignored `build.local.env`; `--out` changes it). Steps:
  1. **Server:** `npm run build`, copy `frontend/dist` → `backend/internal/webui/dist` (gitignored), then `GOOS=windows go build -tags embedui ./cmd/synthicate`.
  2. **Search service:** packaged with **Windows Python** (`py.exe`): a venv in `%LOCALAPPDATA%\Synthicate-build\venv`, then a PyInstaller one-folder build of `search-service/synthicate_search.py` (`serve --port N` / `connect <file>`).
  3. **Downloads,** pinned and SHA-256 checked, cached in `…\Synthicate-build\cache`: MongoDB 8.0.37 (only `mongod.exe` kept) and cloudflared 2026.10.7.
  4. **Install:** never overwrites `synthicate.env` (created once from `party.local.env`'s known keys), `data\` or `auth\`; `--with-login` copies `search-service/.auth/browser.json`.
  5. **Self-check:** `Synthicate.exe --check` (test ports, temporary data; checks health, the Host page and its JS, and a real search through the server).
- **Folder layout:** `Synthicate.exe`, `bin\mongod.exe`, `bin\cloudflared.exe`, `bin\search\synthicate-search.exe` (+ `_internal`), `synthicate.env`, `data\db`, `data\tunnel.json`, `auth\browser.json`, `logs\{server,mongod,search,cloudflared,presence}.log`, `README.txt`.
- **`backend/cmd/synthicate`** (uses `internal/launcher` and `internal/server`, the old `cmd/server` startup moved there; `cmd/server` is now a thin wrapper):
  - **Startup:** refuses to start when the ports are in use (`BusyPorts`: the WSL party uses the same 8090/27018/8002). Then it starts mongod and waits for a ping, starts the search service and waits for `/health` (up to 120 s on a first run), and reports the account (`/account`).
  - **Public link:** reuses the tunnel (`data\tunnel.json`) when the cloudflared PID is alive and the link still answers (`TunnelAnswers`: 502/200 through Cloudflare). Otherwise it starts cloudflared **detached** (it outlives the app, like `party.sh`).
  - **Server and status:** runs the server in-process with the embedded app (`api.StaticHandlerFS(webui.FS())`, env-driven `config.Load`). Then it starts Discord presence in-process (`presence.Poll` + `presence.Run`, Windows pipe directly), prints the links and opens `/host`.
  - **Shutdown:** helpers live in a **Job Object** with kill-on-close, so a crash or a closed window can't leave them behind. On stop: presence cleared, server shut down (rooms saved), search killed, mongod shut down gracefully (`shutdown` command), job closed.
  - **Commands:** `connect` / `disconnect`. **Flags:** `--instance test`, `--check`, `--no-tunnel`, `--new-tunnel`, `--stop-tunnel`, `--no-open`, `--no-presence`. `SYNTHICATE_HOME` overrides the folder (development). When double-clicked, an error keeps the window open ("Press Enter").
- **Ports:** party `TestPorts` 18190 / 28128 / 18112 for `--instance test` / `--check`.

## Commands
Each service's commands are filled in as that phase lands.

| Service | Build | Test | Run |
|---|---|---|---|
| spike | — | manual | `cd spike && python3 -m http.server 8000` → http://localhost:8000/playback.html |
| search-service | `docker build -t synthicate-search search-service` | `cd search-service && python3 -m venv .venv && .venv/bin/pip install -r requirements-dev.txt && .venv/bin/pytest` | dev: `.venv/bin/uvicorn app.main:app --reload --port 8001` · docker: `docker run --rm -p 8001:8000 synthicate-search` |
| backend | `cd backend && go build ./...` · docker: `docker build -t synthicate-backend backend` | `docker run -d --name syn-mongo-test -p 27018:27017 mongo:8` then `cd backend && MONGO_TEST_URI=mongodb://localhost:27018 go test -race ./... && go vet ./...` (without `MONGO_TEST_URI` the Mongo tests skip; **never point it at Atlas**) | `cd backend && go run ./cmd/server` (uses `backend/.env`); local DB: `MONGO_URI=mongodb://localhost:27018 go run ./cmd/server` |
| wsclient (dev) | `cd backend && go build ./cmd/wsclient` | — | `go run ./cmd/wsclient -url ws://localhost:8080/ws -room CODE [-host TOKEN] -nick ann`. Then type `find <query>`, `vote <n>`, `pop`, `skip`, `error`, `pause`, `lock`, `close`, `ban <publicId>`, or raw JSON |
| frontend | `cd frontend && npm run build` (= `tsc -b && vite build`) | `npm run lint` (oxlint) · `npm test` (vitest) | `npm run dev` (proxies `/api` and `/ws` to `VITE_BACKEND_URL`) |
| **e2e (Host + Guest + Layout + Extras + Remote)** | — | `./scripts/e2e.sh [name-filter]` (or `cd frontend && npm run e2e`). **By default it tests the production build:** `vite build --outDir dist-e2e` with `VITE_E2E_HOOKS=1` (the players' `window.__synHost/__synGuest` test hooks, `lib/testHooks.ts`; the app's real build leaves them out), served by the backend with `HOST_ONLY_ROOMS=1` like `party.sh`. So headers, CSP, the host allowlist and CSRF rules are exercised, and `frontend/dist` (served by a running party) is never touched. `E2E_DEV=1` uses the Vite dev server instead. Every suite fails on any CSP violation in our pages (`trackConsole` records `securitypolicyviolation` in the top document only; YouTube's frame has its own policy). `dragTo` waits 300 ms after a drop: dnd-kit swallows clicks until its 50 ms post-drop timer runs, which can run late in a busy headless browser. It starts the stack on a throwaway Mongo with **its own ports** (15173/18080/18001/27029), runs every `frontend/e2e/*.e2e.mjs` in headless Chromium, and tears everything down. **Host (58 checks):** served with CSP + Permissions-Policy, a forged Host gets 421, a cross-site POST gets 403, `A` focuses the host search box, a pasted link shows Import, Esc closes results, the volume slider at 0 mutes, − / + step by 5, the host votes for their own import, a song link imports that song's mix, vote order, **vote-first priority (imports at 0 votes with the host's vote locked, a guest vote lifts an import, an upvoted autoplay song passes 0-vote imports and loses its dim)**, inline controls, people panel, Start party, natural song end (ENDED) → next, autoplay refill, unplayable skip + adder notified, lock, pause, clean mode, refresh resume, end party, **drag to pin (holds against a new real request), unpin, host add via drawer (Host pick), songs-per-person limit**. **Guest (64 checks)**, incl. Phase 20 (remove your own song, the button gone after another vote, "Remove 1/3" for everyone, the host's read-only count, vote-off at 3, the adder notified, re-add blocked),, the secret co-host name (full controls, shown as Host, secret never displayed, a near-miss name gets nothing), the slider at 0 mutes a guest player, with two phone viewports, a desktop guest and a CLI guest: join with a nickname, real search and add, add-as-upvote, **simultaneous votes and un-votes converge**, a skip never pauses the party, no default limit, host limit 2 blocks and ∞ restores, Host pick and Pinned badges, lock (adds blocked, votes allowed), host-away banner, rename, two-column desktop, ban, end party, the moderator's inline controls. **Extras (49 checks):** Played list (collapsed "Played (N)", Add again → In queue, host Play now from Played, open state kept), mouse-wheel volume (±2 per notch, no page scroll), crossfade (Off = one player; on = a ready second player, the host changes song ~3 s early with a blend, a listening guest blends too, only the new song afterwards, setting remembered, Off again = one player), thumbnails (dead art links fall back to the YouTube thumbnail, then a ♪ tile; no broken images anywhere), Now Playing keeps the same height between songs, lyrics (timed lyrics open, the current line follows the music, current-line mode, resize; open/mode/size survive a reload; toggle off; search still finds songs after lyrics open on three screens at once), host hero title|meta row, column-wall tooltip, Play now (with tooltip) for everyone, first-song tutorial (shown, ✕ remembered, ended by the first add), song/artist links, tag tooltips, GitHub + party link chip in the top row, secret animations (off by default, slow clicks ignored, 10 quick clicks on, device-only, vote → fireworks, add → sparkles, remove → burn, style/intensity saved, 10 clicks off). **Remote (20 checks, Phase 19):** join alerts reach the host only (and a guest's refresh isn't announced again), Host Audio Mode (no player iframe on guests, badge, no volume, the card follows the song, guests still add; off brings the player back), the Party style refills autoplay without an account, Chaos Mode (10 lyrics toggles unlock it, device-only, click → wiggle + confetti, intensity saved, **off leaves no listeners, animations or canvas**, the menu stays after a reload), and the watchdog's single retry `<script>`. **Layout (24 checks):** the player recovers when the YouTube API fails to load once, the crossfade slider sits under the volume (both wide), once a song played, the Played strip opens above the queue without pushing anything off-screen (1050×900 and 1720×1440); also 1720×1440 (half ultra-wide) and dragging the column divider (resizes, remembered after reload); the Host at 1050×900 (Now Playing + every control on the left without scrolling, the queue over the people list on the right, hiding people grows the queue, no horizontal scroll) and 1920×1080, guests at 1440×900 (two columns, a screen-tall right column, hiding people grows the queue) and 390×844 (stacked), and clean stream. Screenshots in `frontend/e2e/artifacts/` | — |
| **party (real use)** | — | — | `./scripts/party.sh [--no-tunnel] [--no-open] [--reset-data] [--new-tunnel] [--stop-tunnel]`. It builds, starts Mongo (persistent volume `synthicate-mongo`) and search on 127.0.0.1, starts (or **reuses**) the **Cloudflare quick tunnel**: the tunnel runs in its own session and survives Ctrl-C (pid/URL/port in `.party/tunnel.*`), so the next run keeps the same public link; if that link no longer answers `/api/health` within 15 s, a new tunnel opens and the backend restarts with the new `PUBLIC_URL`. A tunnel that dies mid-party only warns. Then then the backend serving the built SPA on **:8090** with `PUBLIC_URL`/`ALLOWED_ORIGINS` set from the tunnel URL. Logs go to `.party/` (gitignored). Ctrl-C stops everything except the tunnel. **Stopping:** cleanup waits only for the backend (TERM, 5 s, KILL), `docker stop -t 2`, ignores further Ctrl-C while it runs, and also runs on SIGHUP (terminal closed); the kept tunnel is `disown`ed so nothing waits for it (it used to: a bare `wait` hung shutdown whenever a fresh tunnel had been started). **Leftovers:** on start it kills a previous run's backend (`.party/backend.pid`, or the process on the port if it's our `bin/server`) and removes its containers (incl. pre-rename `dj-*`), then fails only if a foreign process holds a port (and names it). **Platforms:** WSL detected via `/proc/sys/kernel/osrelease`; after the backend starts it asks Windows (`powershell.exe Invoke-WebRequest`) whether `localhost:PORT` is reachable; if WSL's forwarding is down (NAT mode) it rebinds to `0.0.0.0` (the NAT VM address is only reachable from Windows), adds `http://<WSL IP>:PORT` to `ALLOWED_ORIGINS` and prints/opens that host URL (`PARTY_WSL_IP=1` forces it). Native Linux/macOS skip all of that; portable helpers (`ps -o command=`, `ss`/`lsof`, `setsid`/python `os.setsid`, `xdg-open`/`open`; WSL: `wslview`/`explorer.exe`). `PARTY_INSTANCE=name` runs a fully separate test party (own containers, volume, `.party-name/` **and ports 18090/28018/18002** unless `PARTY_*PORT` are set). Leftover cleanup never stops a backend recorded in another run dir's `backend.pid`: if such a live party holds the port, it stops with a message. (Before Phase 17 a test instance used port 8090 and its cleanup stopped the real party.) |
| **Windows app** | `./scripts/build-exe.sh [--out 'C:\Apps'] [--with-login] [--skip-check]` (WSL; see "Windows app (Phase 16)") | `cd backend && go test ./internal/launcher/` · `Synthicate.exe --check` (the build runs it) | double-click `C:\Apps\Synthicate\Synthicate.exe` · `Synthicate.exe connect` |
| **whole stack** | — | — | `./scripts/dev.sh` (search container + backend using `backend/.env` + Vite on :5173; ports overridable: `BACKEND_PORT=8090 ./scripts/dev.sh` if 8080 is taken). `DJ_LOCAL_MONGO=1 ./scripts/dev.sh` uses a throwaway Mongo instead of Atlas. Ctrl-C stops everything |

## Phases
| # | Phase | Status |
|---|---|---|
| 0 | Playback spike (throwaway) | ✅ |
| 1 | Search microservice (Python) | ✅ |
| 2 | Core backend + DB (Go + Mongo) | ✅ |
| 3 | Real-time sockets, queue rules, autoplay | ✅ |
| 4 | Host view (stream canvas, playback loop) | ✅ |
| 5 | Guest view (join, search, vote) | ✅ |
| 6 | **Local party mode + CI** (replaces "Compose + CI/CD → Proxmox") | ✅ |
| 7 | **Host queue control**: drag-to-pin, host search and add, song-limit control, host badges | ✅ |
| 8 | **Single room + listen-along**: no codes, auto-start, guests play on their own device in sync, local volume, YouTube Music catalog, 10-song autoplay buffer, QR toggle | ✅ |
| 9 | **Roles + host tools**: moderators, people list, Restart, Clear queue, Accept-videos toggle, playlist import, Copy public link | ✅ |
| 20 | **Remove own song + vote-off**: guests take back their own unvoted songs; the crowd votes a song off at 66% of the people present (adder excluded, min 3), 30-min re-add block | ✅ |
| 19 | **Leaks, Dislike, styles, alerts, Host Audio, Chaos**: memory-leak audit and fixes, host Dislike, varied autoplay with Familiar/Discover/Deep cuts/Party/Chill styles, host-only join alerts, Host Audio Mode (guests become a jukebox remote), secret Chaos Mode | ✅ |
| 18 | **YouTube Music history**: autoplay songs and the host's picks go into the owner's watch history after 30 s | ✅ |
| 17 | **Security review + hardening**: host allowlist (DNS rebinding), CSRF checks, per-IP WebSocket limits (co-host guessing, room flooding), CSP + Permissions-Policy, nickname spoofing, search-service trusted hosts, private Windows login, x/crypto; e2e on the production build; CI vuln scans + Windows build; YouTube API watchdog; safe `PARTY_INSTANCE` | ✅ |
| 16 | **Standalone Windows app**: `scripts/build-exe.sh` → `C:\Apps\Synthicate\Synthicate.exe` (embedded app, packaged search service, MongoDB, cloudflared, Discord status; no WSL/Docker) | ✅ |
| 15 | **Crossfade, wheel volume, Played list, thumbnails**: per-device crossfade (two players, host starts the next song early), mouse-wheel volume, "Played" list with Add again / Play now, broken-art fallback, skip-pauses-party fix | ✅ |
| 14 | **Discord Rich Presence**: "Listening to Synthicate" with title, artist, cover, time bar, Join button; works from WSL (Discord on Windows), Windows, Linux, macOS | ✅ |
| 13 | **Play now, lyrics, host search**: Play now on any queued song, lyrics panel (YouTube Music + LRCLIB, all / current line, resizable), guest-style host search+import box, title|meta hero row, always listen, expired-login detection | ✅ |
| 12 | **Synthicate**: rename, ultra-wide host, resizable split, song/artist links, tag tooltips, host Like, party link + GitHub in the top row, secret animations, first-song tutorial | ✅ |
| 11 | **Mix import + personal autoplay + co-host**: song links import that song's mix; autoplay from the connected YouTube Music account; secret co-host nickname | ✅ |
| 10 | **Vote-first queue + redesign**: votes → tier → fairness → time; imports at 0 votes; PC-first dark glass UI (now a two-column split: Now Playing + controls | queue + collapsible people) | ✅ |

**Status:** Phases 0–20 done (Phase 20 = remove your own song, vote a song off).

Before: Phases 0–19 done (Phase 19 = leak fixes, Dislike, autoplay styles, join alerts, Host Audio Mode, Chaos Mode).

Before: Phases 0–17 done (Phase 17 = security review + hardening; see "Security model").

Before: Phases 0–16 done (Phase 16 = the standalone Windows app, `scripts/build-exe.sh`).

Before: Phases 0–15 done (Phase 15 = crossfade, wheel volume, Played list, thumbnail fallback).

Before: Phases 0–14 done (Phase 14 = Discord Rich Presence via `cmd/presence`).

Before: Phases 0–13 done (Phase 13 = Play now, lyrics panel, host search box, hero row, always-listen, expired-login detection).

Before: Phases 0–12 done (Phase 12 = the Synthicate rename, ultra-wide host layout, resizable split, song/artist links, tooltips, host Like, top-row party link + GitHub button, secret animations, first-song tutorial). Earlier: Phase 11 = song-link mix import, account-personalized autoplay via `connect-ytmusic.sh`, secret co-host nickname.

Earlier: Phases 0–10 done (Phase 10 = vote-first sort, 0-vote imports, PC-first glass redesign; since then a two-column split with inline controls and a collapsible people list, and the slider at 0 mutes). A check-up on 2026-11-14 pinned the Go toolchain to 1.26.11 (clears the standard-library findings from `govulncheck`), added `BIND_ADDR` / `HOST_ONLY_ROOMS` and security headers, and removed the unused `deploy/` folder.

**Maintenance checks:** `cd backend && go run golang.org/x/vuln/cmd/govulncheck@latest ./...`, `cd frontend && npm audit --omit=dev`, `search-service/.venv/bin/pip-audit -r search-service/requirements.txt`.

### Phase 6: Local party mode + CI (done; see "Commands" and `README.md`)
- **CI** (`.github/workflows/ci.yml`) runs on every push and PR, with three jobs:
  - **backend:** gofmt, vet, a Windows vet/build of `cmd/synthicate`, govulncheck v1.1.4, then `go test -race` against a `mongo:8` service
  - **search-service:** pytest, pip-audit 2.9.0 on `requirements.txt`
  - **frontend:** build, lint (oxlint), vitest, `npm audit --omit=dev --audit-level=high` (the app's dependencies only)

  The browser **e2e** job runs only from a manual "Run workflow" trigger, because it uses live YouTube Music. Validate the workflow with `cd backend && go run github.com/rhysd/actionlint/cmd/actionlint@latest ../.github/workflows/ci.yml`.

The original Phase 6 plan follows for reference.
The owner runs the app on their own PC for each party and shares it through a Cloudflare quick tunnel. There's no server deployment.
- **`./scripts/party.sh`:** one command, Ctrl-C stops everything.
  1. Builds the frontend (production) and backend.
  2. Starts the search-service container and a **persistent local MongoDB** (Docker volume `synthicate-mongo`, so rooms survive restarts).
  3. Starts the backend, which **serves the built SPA as well as `/api` and `/ws` on one port**.
  4. Starts `cloudflared tunnel --url http://localhost:<port>` and reads the random `https://*.trycloudflare.com` URL from its output.
  5. Hands that URL to the backend as the public URL, then opens the Host page.
- **QR code / join link from the runtime URL:** the tunnel URL changes every run, so a build-time `VITE_PUBLIC_URL` can't work. The backend exposes it via a small `GET /api/config` → `{ publicUrl }`, and the Host screen's QR code uses it. Fallback: `window.location.origin`.
- **Backend:**
  - Serves static files with an SPA fallback, with cache headers for hashed assets.
  - Config: `STATIC_DIR`, `PUBLIC_URL`.
  - Allows the tunnel origin. Same-host passes because cloudflared forwards the Host header; `ALLOWED_ORIGINS` is the fallback.
- **GitHub Actions CI** (`.github/workflows/ci.yml`, on push and PR):
  - Go `vet` + `test -race` with a MongoDB service container
  - Python `pytest`
  - frontend `build` + `lint` + `test`
  - optionally the e2e suite
  - `actionlint` passes
- **Acceptance:**
  - `party.sh` brings everything up with one command, prints the tunnel URL, and the QR code shows it.
  - A phone on mobile data can join through the tunnel and vote.
  - Ctrl-C leaves nothing running.
  - Rooms survive a restart.
  - CI is green on the first push.
- `dev.sh` and `e2e.sh` stay as they are for development.

### Phase 7: Host queue control (done; rules in "Product rules", messages in the WS contract)
- **Drag-and-drop reorder on the streamed Host screen** (in the controls area; `H` hides it for a clean stream):
  - The host can scroll the full queue, not only the top 8.
  - A dropped song is **pinned to that slot**, and every other song keeps sorting by votes around it.
  - A pinned slot moves up as songs play, so "3rd" means "3 songs from now". The host can unpin.
  - New contract message: `host_move_song {itemId, toIndex}` / `host_unpin_song {itemId}`.
  - Pin state is persisted and shown in DTOs.
- **Host search and add on the Host screen** (also inside the controls area): the same search UX as guests. Host songs are ranked by votes like everyone's, and the host has no song limit.
- **Song-limit control:**
  - The fixed 3-song cap is **removed**.
  - The host sets **one "Songs per person" limit** (∞ / 1 / 2 / 3 / 5 / 10), **default ∞**, and can change it live with `host_set_song_limit {limit}`.
  - The current limit is broadcast in `queue_updated`, so guests' counters and buttons follow it.
- **Guest-visible badges:** "Host pick" on songs the host added, and "Pinned by host" on pinned songs. Guest DTOs get `isHost` / `pinned`.
- **Acceptance:**
  - Unit tests for the pin and limit rules (pins survive votes, pops, removals and bans).
  - Host + guest e2e cover dragging (including a pin holding its slot against higher-voted songs), host search and add, and changing the limit live.
  - `CLAUDE.md` contract updated.

## Phase 0 findings (2026-11-13; details in `spike/README.md`)
- Playback in the iFrame player is ad-free with the Host signed in to YouTube Premium in the same browser.
- A **Start party** click (`playVideo()` inside the click handler) starts playback with sound.
- **Muted** autoplay without a gesture works (confirmed on a re-run).
- **Background tab:** hidden for 11.7 min, the player advanced ENDED → `loadVideoById` → PLAYING twice, including at about 7.6 min hidden. JS timers were never throttled (5.0 s heartbeat throughout), because Chrome exempts tabs that are playing audio.
- Clicks or pauses inside the iframe can be detected: window `blur`, with the iframe as `activeElement`, plus a PAUSED the page didn't request.
- Not captured: unmuted no-gesture autoplay and exact `onError` codes. Neither blocks the design. TV browsers are no longer relevant (the Host is a desktop PC). Discord Go Live capture is checked in the Phase 4 manual test.

Resulting design rules for the Host view:
- Require a **Start party** click before the first unmuted `playVideo()`.
- **After a Host refresh or reconnect mid-party**, try to resume. If the player doesn't reach PLAYING within about 3 s (or `onAutoplayBlocked` fires), show a full-screen "Tap to resume" overlay. Don't fall back to muted autoplay silently: a muted party is worse than an obvious prompt.
- Treat **any** `onError` code (2/5/100/101/150/153) as unplayable: send `song_error`, then advance.
- Drive playback from player events (`ENDED`, `onError`), never from JS timers, which are throttled in background tabs. On the WebSocket side, keep-alive uses server-sent ping frames (gorilla), which the browser answers at the protocol level with no JS timer. The Host client must also send `host_pop_next` from the `ENDED` handler, not from a timer.
- A PAUSED state the app didn't request means the Host clicked inside the video. Report it to the backend as `host_pause`, so guests see the real state.
- Use `host: https://www.youtube.com` (not `youtube-nocookie`) so the Premium session applies, and serve over http(s), never `file://`.
