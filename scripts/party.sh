#!/usr/bin/env bash
# Run a DemocraJam party from this PC, shared with friends through a Cloudflare quick tunnel.
#
#   ./scripts/party.sh               # build, start everything, open the tunnel, open the Host page
#   ./scripts/party.sh --no-tunnel   # local only (no public URL)
#   ./scripts/party.sh --no-open     # don't open the browser
#   ./scripts/party.sh --reset-data  # wipe saved rooms (the MongoDB volume) before starting
#
# Ctrl-C stops everything. Rooms are kept in the Docker volume "democrajam-mongo".
# Ports (override with env): PARTY_PORT=8090 PARTY_MONGO_PORT=27018 PARTY_SEARCH_PORT=8002
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="${PARTY_PORT:-8090}"
MONGO_PORT="${PARTY_MONGO_PORT:-27018}"
SEARCH_PORT="${PARTY_SEARCH_PORT:-8002}"
MONGO_CTR=dj-mongo-party
SEARCH_CTR=dj-search-party
VOLUME=democrajam-mongo
RUN_DIR="$ROOT/.party" # logs; also the backend's working dir, so backend/.env (Atlas) is NOT loaded
TUNNEL=1 OPEN=1 RESET=0

for arg in "$@"; do
  case "$arg" in
    --no-tunnel) TUNNEL=0 ;;
    --no-open) OPEN=0 ;;
    --reset-data) RESET=1 ;;
    -h | --help) sed -n '2,10p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "unknown option: $arg (see --help)"; exit 2 ;;
  esac
done

c_pink=$'\033[1;35m' c_green=$'\033[1;32m' c_red=$'\033[1;31m' c_dim=$'\033[2m' c_off=$'\033[0m'
log() { printf '%s[party]%s %s\n' "$c_pink" "$c_off" "$*"; }
die() { printf '%s[party]%s %s\n' "$c_red" "$c_off" "$*" >&2; exit 1; }

# ---- 1. Pre-flight ---------------------------------------------------------------------------
need() { command -v "$1" >/dev/null 2>&1 || die "$1 is not installed. $2"; }
need docker "Install Docker Desktop (with WSL integration) or Docker Engine."
need go "Install Go: https://go.dev/dl/"
need node "Install Node.js 20+: https://nodejs.org/"
need npm "It comes with Node.js."
need curl "sudo apt install curl"
if [[ $TUNNEL == 1 ]]; then
  need cloudflared "Install it: https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/ (or use --no-tunnel)."
fi
docker info >/dev/null 2>&1 || die "Docker isn't running. Start Docker Desktop and try again."
port_busy() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }
for p in "$PORT" "$MONGO_PORT" "$SEARCH_PORT"; do
  port_busy "$p" && die "port $p is already in use. Pick another, e.g. PARTY_PORT=8091 ./scripts/party.sh"
done
mkdir -p "$RUN_DIR"

# ---- cleanup ---------------------------------------------------------------------------------
PIDS=()
cleanup() {
  trap - EXIT INT TERM
  echo
  log "stopping the party…"
  for pid in "${PIDS[@]}"; do kill "$pid" 2>/dev/null || true; done
  wait 2>/dev/null || true
  docker stop "$SEARCH_CTR" "$MONGO_CTR" >/dev/null 2>&1 || true
  log "stopped. Rooms are saved (use --reset-data to wipe them)."
}
trap cleanup EXIT
trap 'exit 130' INT TERM

if [[ $RESET == 1 ]]; then
  docker rm -f "$MONGO_CTR" >/dev/null 2>&1 || true
  docker volume rm "$VOLUME" >/dev/null 2>&1 && log "saved rooms wiped" || log "no saved rooms to wipe"
fi

# ---- 2. Build --------------------------------------------------------------------------------
log "building the app…"
[[ -d "$ROOT/frontend/node_modules" ]] || (cd "$ROOT/frontend" && npm ci --no-fund --no-audit --loglevel=error)
(cd "$ROOT/frontend" && npm run build --silent >"$RUN_DIR/frontend-build.log" 2>&1) || { tail -20 "$RUN_DIR/frontend-build.log"; die "frontend build failed"; }
(cd "$ROOT/backend" && go build -o bin/server ./cmd/server) || die "backend build failed"
docker build -q -t democrajam-search "$ROOT/search-service" >/dev/null || die "search-service image build failed"

# ---- 3. Services (bound to 127.0.0.1 only) ---------------------------------------------------
docker rm -f "$SEARCH_CTR" "$MONGO_CTR" >/dev/null 2>&1 || true
docker run -d --rm --name "$MONGO_CTR" -p "127.0.0.1:$MONGO_PORT:27017" -v "$VOLUME:/data/db" mongo:8 >/dev/null
# A connected YouTube Music account (./scripts/connect-ytmusic.sh) makes autoplay follow your taste.
SEARCH_ARGS=()
if [[ -f "$ROOT/search-service/.auth/browser.json" ]]; then
  SEARCH_ARGS=(--user "$(id -u):$(id -g)" -e HOME=/tmp -v "$ROOT/search-service/.auth:/auth:ro" -e YTM_AUTH_FILE=/auth/browser.json)
fi
docker run -d --rm --name "$SEARCH_CTR" -p "127.0.0.1:$SEARCH_PORT:8000" "${SEARCH_ARGS[@]}" democrajam-search >/dev/null
if [[ ${#SEARCH_ARGS[@]} -gt 0 ]]; then
  log "YouTube Music account connected: autoplay follows your taste"
else
  log "no YouTube Music account connected (autoplay uses song radio; see ./scripts/connect-ytmusic.sh)"
fi
log "database and search service started"

# ---- 4. Tunnel -------------------------------------------------------------------------------
PUBLIC_URL=""
if [[ $TUNNEL == 1 ]]; then
  log "opening the Cloudflare quick tunnel…"
  cloudflared tunnel --no-autoupdate --url "http://localhost:$PORT" >"$RUN_DIR/cloudflared.log" 2>&1 &
  PIDS+=($!)
  for _ in $(seq 1 60); do
    PUBLIC_URL="$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' "$RUN_DIR/cloudflared.log" | head -1 || true)"
    [[ -n "$PUBLIC_URL" ]] && break
    kill -0 "${PIDS[-1]}" 2>/dev/null || break
    sleep 0.5
  done
  if [[ -z "$PUBLIC_URL" ]]; then
    tail -15 "$RUN_DIR/cloudflared.log" >&2
    die "couldn't get a tunnel URL (see $RUN_DIR/cloudflared.log). Try again, or run with --no-tunnel."
  fi
fi

# ---- 5. Backend (serves the built app + /api + /ws on one port) -----------------------------
BACKEND_ENV=(
  PORT="$PORT"
  BIND_ADDR=127.0.0.1
  HOST_ONLY_ROOMS=1
  STATIC_DIR="$ROOT/frontend/dist"
  MONGO_URI="mongodb://127.0.0.1:$MONGO_PORT"
  MONGO_DB=democrajam
  SEARCH_SERVICE_URL="http://127.0.0.1:$SEARCH_PORT"
)
# Local, gitignored party settings (see party.env.example). Only known keys; values never printed.
if [[ -f "$ROOT/party.local.env" ]]; then
  while IFS='=' read -r key value; do
    value="${value%$'\r'}"
    value="${value#\"}" value="${value%\"}"
    case "$key" in
      COHOST_NICKNAME | AUTOPLAY_SOURCE) [[ -n "$value" ]] && BACKEND_ENV+=("$key=$value") ;;
    esac
  done < <(grep -E '^[A-Z_]+=' "$ROOT/party.local.env" || true)
  log "loaded party.local.env"
fi
if [[ -n "$PUBLIC_URL" ]]; then
  BACKEND_ENV+=(PUBLIC_URL="$PUBLIC_URL" ALLOWED_ORIGINS="$PUBLIC_URL,http://localhost:$PORT,http://127.0.0.1:$PORT")
fi
(cd "$RUN_DIR" && exec env "${BACKEND_ENV[@]}" "$ROOT/backend/bin/server") >"$RUN_DIR/backend.log" 2>&1 &
PIDS+=($!)
BACKEND_PID=$!
for _ in $(seq 1 120); do
  curl -sf "http://localhost:$PORT/api/health" >/dev/null 2>&1 && break
  kill -0 "$BACKEND_PID" 2>/dev/null || { tail -15 "$RUN_DIR/backend.log" >&2; die "backend failed to start (see $RUN_DIR/backend.log)"; }
  sleep 0.5
done
curl -sf "http://localhost:$PORT/api/health" >/dev/null || die "backend not healthy (see $RUN_DIR/backend.log)"

if [[ -n "$PUBLIC_URL" ]]; then
  log "waiting for the tunnel to go live…"
  for _ in $(seq 1 60); do
    curl -sf -m 5 "$PUBLIC_URL/api/health" >/dev/null 2>&1 && break
    sleep 1
  done
  curl -sf -m 5 "$PUBLIC_URL/api/health" >/dev/null 2>&1 || log "${c_red}warning:${c_off} the tunnel URL isn't reachable yet; it usually comes up within a minute."
fi

# ---- 6. Ready --------------------------------------------------------------------------------
HOST_URL="http://localhost:$PORT/host"
echo
printf '  %s🎉 DemocraJam party is running%s\n\n' "$c_green" "$c_off"
printf '  Host (open on this PC, signed in to YouTube Premium):  %s\n' "$HOST_URL"
if [[ -n "$PUBLIC_URL" ]]; then
  printf '  Friends join at:  %s%s/%s   (the QR code on the Host screen points here)\n' "$c_green" "$PUBLIC_URL" "$c_off"
else
  printf '  %sNo tunnel (--no-tunnel): only this PC can join.%s\n' "$c_dim" "$c_off"
fi
printf '  %sLogs: %s · Ctrl-C to stop%s\n\n' "$c_dim" "$RUN_DIR" "$c_off"

if [[ $OPEN == 1 ]]; then
  for opener in wslview explorer.exe xdg-open open; do
    if command -v "$opener" >/dev/null 2>&1; then
      "$opener" "$HOST_URL" >/dev/null 2>&1 || true
      break
    fi
  done
fi

# Keep running until Ctrl-C or until a process dies.
wait -n "${PIDS[@]}" 2>/dev/null || true
log "${c_red}a process exited unexpectedly${c_off}; see $RUN_DIR/*.log"
exit 1
