# CLAUDE.md — DemocraJam

DemocraJam is a collaborative jukebox for parties. A Host creates a room and plays music through YouTube in their browser. Guests join with a 4-character code, search for songs, and vote them up in a real-time queue.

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
| Infra | Docker, Docker Compose, GitHub Actions → GHCR (`linux/amd64`), Watchtower (label-based), Cloudflare Tunnel (`cloudflared`) on Proxmox. |

Expected scale: about 5 concurrent rooms, up to 50 guests each.

## Repo layout
```
/search-service    Python FastAPI service (search + radio)
/backend           Go API + WebSocket hub
/frontend          React SPA (Host and Guest views)
/deploy            docker-compose.yml, .env.example, nginx config
/spike             Phase 0 throwaway experiments (not part of the app)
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
- The Host gets a room code and a **host token** (stored in `localStorage`; only its hash is stored in the DB). Guests see a "Host disconnected" banner while the Host is away.
- Rooms expire 12 h after creation or last activity. The Host can close a room manually.
- Guests are anonymous: a UUID in `localStorage` plus an optional nickname.
- Adding a song that is already queued counts as an upvote. Each guest has one toggleable vote per song. A guest can have at most 3 pending songs they added.
- **Sort order:** non-autoplay before autoplay → votes desc → the adder with the fewest songs played so far → oldest `addedAt`.
- Search drops tracks longer than 10 minutes. The Go layer rate-limits and caches search results.
- When the queue is empty, the backend asks for radio tracks based on the last played song and queues them as autoplay items (0 votes, not counted toward any cap).
- Host-only actions: skip, remove song, pause/resume, ban guest, lock/unlock queue.

## WebSocket contract (DRAFT — finalized in Phase 3)
Endpoint: `GET /ws?room={code}`. Every message is `{ "type": string, "payload": object }`. These are mirrored as TypeScript types in `frontend/src/types/ws.ts`.

Shared shapes:
```ts
Song      = { videoId, title, artist, thumbnail, durationSeconds }
QueueItem = { id, song: Song, addedBy: { guestId, nickname? } | null, votes: number,
              votedByMe: boolean, isAutoplay: boolean, addedAt: string /* ISO */ }
```

Client → server:
| type | payload | who |
|---|---|---|
| `join_room` | `{ guestId, nickname?, hostToken? }` | all |
| `add_song` | `{ song: Song }` | guest |
| `toggle_vote` | `{ itemId }` | guest |
| `song_error` | `{ itemId, errorCode }` | host |
| `host_pop_next` | `{}` | host |
| `host_skip` | `{}` | host |
| `host_remove_song` | `{ itemId }` | host |
| `host_pause` / `host_resume` | `{}` | host |
| `host_ban_guest` | `{ guestId }` | host |
| `host_lock_queue` | `{ locked: boolean }` | host |

Server → client:
| type | payload |
|---|---|
| `queue_updated` | `{ queue: QueueItem[], locked: boolean }` |
| `now_playing` | `{ item: QueueItem \| null, paused: boolean }` |
| `host_status` | `{ connected: boolean }` |
| `room_closed` | `{ reason: string }` |
| `error` | `{ code: string, message: string }` (codes such as `cap_reached`, `queue_locked`, `banned`, `not_host`, `song_unplayable`) |

## Search service API (internal, port 8000 in the container)
Only the Go backend calls it. Every response is JSON.
- `GET /health` → `{"status":"ok"}` (liveness; does not call YouTube)
- `GET /search?q=&limit=` → `Song[]`. YouTube Music `songs` filter; `limit` defaults to 20, range 1–50.
- `GET /radio?videoId=&limit=` → `Song[]`. `get_watch_playlist(radio=True)` with the seed track excluded; `limit` defaults to 10, range 1–50.
- Every `Song` has a `videoId`, a known `durationSeconds` of at most 600, and is unique by `videoId`. Thumbnails are upscaled to 544px when the URL is a Google image URL.
- Errors: `{"error":{"code","message"}}`.
  - `400` with code `empty_query`, `query_too_long` (more than 200 chars), `invalid_video_id`, or `invalid_request`
  - `502 upstream_error`, `504 upstream_timeout` (`SEARCH_TIMEOUT_SECONDS`, default 8), `500 internal_error`
- Env: see `search-service/.env.example`. No secrets; ytmusicapi runs unauthenticated.

## Backend REST API (Go, port 8080)
Errors use the same shape as the search service: `{"error":{"code","message"}}`. Unknown routes return `404 not_found` and wrong methods `405 method_not_allowed`.

| Route | Success | Errors |
|---|---|---|
| `GET /api/health` | `200 {"status":"ok","mongo":"ok"}` | `503 {"status":"degraded","mongo":"down"}` |
| `POST /api/rooms` | `201 {code, hostToken, expiresAt}` | `429 rate_limited` (3 burst, then 1 per 10 s per IP; `Retry-After` header), `500 internal_error` |
| `GET /api/rooms/{code}` | `200 {code, locked, createdAt, expiresAt}` (code is case-insensitive) | `400 invalid_room_code`, `404 room_not_found` (also when past `expiresAt`) |
| `GET /api/search?q=` | `200 Song[]` (cached 2 min by lowercased query) | `400 empty_query` / `query_too_long`, `429 rate_limited` (10 burst, then 2/s per IP), `502 search_unavailable`, `504 search_timeout` |

- **Host token:** 32 random bytes, base64url. Only its SHA-256 hex is stored (`hostTokenHash`). Compare with `room.VerifyToken`, which runs in constant time.
- **Client IP for rate limits:** `CF-Connecting-IP` → `X-Real-IP` → first `X-Forwarded-For` → `RemoteAddr`. The backend must only be reachable through Nginx/cloudflared, never exposed directly.
- **Mongo `rooms` collection:** unique index `roomCode_unique`, TTL index `expiresAt_ttl` (`expireAfterSeconds: 0`). `Repository.Touch` pushes `expiresAt` to now + `ROOM_TTL` on activity.

### Backend env (`backend/.env.example`)
| Var | Default |
|---|---|
| `PORT` | `8080` |
| `MONGO_URI` | **required** (Atlas `mongodb+srv://`; the URI is never logged) |
| `MONGO_DB` | `democrajam` |
| `SEARCH_SERVICE_URL` | `http://localhost:8001` |
| `SEARCH_TIMEOUT` | `10s` |
| `SEARCH_CACHE_TTL` | `2m` |
| `SEARCH_CACHE_MAX` | `500` |
| `ROOM_TTL` | `12h` |
| `LOG_LEVEL` | `info` |

`cmd/server` loads `backend/.env` when it exists. Real env vars win over the file, and `${VAR}` references in it are expanded.

**Never read or print `backend/.env`.** It holds the real Atlas credentials.

## Commands
Each service's commands are filled in as that phase lands.

| Service | Build | Test | Run |
|---|---|---|---|
| spike | — | manual | `cd spike && python3 -m http.server 8000` → http://localhost:8000/playback.html |
| search-service | `docker build -t democrajam-search search-service` | `cd search-service && python3 -m venv .venv && .venv/bin/pip install -r requirements-dev.txt && .venv/bin/pytest` | dev: `.venv/bin/uvicorn app.main:app --reload --port 8001` · docker: `docker run --rm -p 8001:8000 democrajam-search` |
| backend | `cd backend && go build ./...` · docker: `docker build -t democrajam-backend backend` | `docker run -d --name dj-mongo-test -p 27018:27017 mongo:8` then `cd backend && MONGO_TEST_URI=mongodb://localhost:27018 go test -race ./... && go vet ./...` (without `MONGO_TEST_URI` the Mongo tests skip; **never point it at Atlas**) | `cd backend && go run ./cmd/server` (uses `backend/.env`); local DB: `MONGO_URI=mongodb://localhost:27018 go run ./cmd/server` |
| frontend | `npm run build` | `npm run lint` | `npm run dev` |
| deploy | — | `docker compose -f deploy/docker-compose.yml config` | `docker compose -f deploy/docker-compose.yml up` |

## Phases
0. Playback spike (throwaway) · 1. Search service · 2. Core backend + DB · 3. WebSockets · 4. Host view · 5. Guest view · 6. Compose + CI/CD

**Status:** Phases 0–2 done. Phase 3 is next.

## Phase 0 findings (2026-11-13; details in `spike/README.md`)
- Playback in the iFrame player is ad-free with the Host signed in to YouTube Premium in the same browser.
- A **Start party** click (`playVideo()` inside the click handler) starts playback with sound.
- **Muted** autoplay without a gesture reached PLAYING. It then paused, most likely from a click inside the iframe.
- In a **hidden tab**, ENDED → `loadVideoById` → PLAYING worked within 0.55 s. JS timers weren't throttled in about 15 s hidden; Chrome throttles timers to roughly once a minute after 5+ min hidden.
- Not captured: unmuted no-gesture autoplay, exact `onError` codes, and TV browsers. None of these block the design.

Resulting design rules for the Host view:
- Require a **Start party** click before the first unmuted `playVideo()`.
- **After a Host refresh or reconnect mid-party**, try to resume. If the player doesn't reach PLAYING within about 3 s (or `onAutoplayBlocked` fires), show a full-screen "Tap to resume" overlay. Don't fall back to muted autoplay silently: a muted party is worse than an obvious prompt.
- Treat **any** `onError` code (2/5/100/101/150/153) as unplayable: send `song_error`, then advance.
- Drive playback from player events (`ENDED`, `onError`), never from JS timers, which are throttled in background tabs. On the WebSocket side, keep-alive uses server-sent ping frames (gorilla), which the browser answers at the protocol level with no JS timer. The Host client must also send `host_pop_next` from the `ENDED` handler, not from a timer.
- A PAUSED state the app didn't request means the Host clicked inside the video. Report it to the backend as `host_pause`, so guests see the real state.
- Use `host: https://www.youtube.com` (not `youtube-nocookie`) so the Premium session applies, and serve over http(s), never `file://`.
