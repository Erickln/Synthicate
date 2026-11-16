#!/usr/bin/env bash
# Local dev stack: search service (Docker) + Go backend + Vite dev server. Ctrl-C stops everything.
#
#   ./scripts/dev.sh                  # backend uses backend/.env (your Atlas MONGO_URI)
#   DJ_LOCAL_MONGO=1 ./scripts/dev.sh # throwaway local MongoDB container instead of Atlas
#   Ports: SEARCH_PORT (8001) BACKEND_PORT (8080) FRONTEND_PORT (5173) MONGO_PORT (27019)
#
# Then open http://localhost:5173 (phones on your LAN: http://<this-pc-ip>:5173).
# Port 8080 busy with another app? Run e.g. BACKEND_PORT=8090 ./scripts/dev.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SEARCH_PORT="${SEARCH_PORT:-8001}"
BACKEND_PORT="${BACKEND_PORT:-8080}"
FRONTEND_PORT="${FRONTEND_PORT:-5173}"
MONGO_PORT="${MONGO_PORT:-27019}"
SEARCH_CTR="${SEARCH_CTR:-syn-search-dev}"
MONGO_CTR="${MONGO_CTR:-syn-mongo-dev}"
PIDS=()

log() { printf '\033[1;35m[dev]\033[0m %s\n' "$*"; }

cleanup() {
  log "stopping…"
  for pid in "${PIDS[@]}"; do kill "$pid" 2>/dev/null || true; done
  wait 2>/dev/null || true
  docker stop "$SEARCH_CTR" >/dev/null 2>&1 || true
  [[ "${DJ_LOCAL_MONGO:-}" == 1 ]] && docker stop "$MONGO_CTR" >/dev/null 2>&1 || true
}
trap cleanup EXIT
trap 'exit 130' INT TERM

wait_for() { # url, name
  for _ in $(seq 1 60); do curl -sf "$1" >/dev/null && return 0; sleep 0.5; done
  log "$2 did not become healthy at $1"; return 1
}

# 1. Search service
# Always build: instant when cached, and never runs a stale image after search-service changes.
log "building search-service image…"
docker build -q -t synthicate-search "$ROOT/search-service" >/dev/null
docker rm -f "$SEARCH_CTR" >/dev/null 2>&1 || true
SEARCH_ARGS=()
# Use the connected YouTube Music account, if any (DJ_NO_YTM_AUTH=1 skips it, as e2e does).
if [[ -f "$ROOT/search-service/.auth/browser.json" && -z "${DJ_NO_YTM_AUTH:-}" ]]; then
  SEARCH_ARGS=(--user "$(id -u):$(id -g)" -e HOME=/tmp -v "$ROOT/search-service/.auth:/auth:ro" -e YTM_AUTH_FILE=/auth/browser.json)
  log "YouTube Music account connected"
fi
docker run -d --rm --name "$SEARCH_CTR" -p "$SEARCH_PORT:8000" "${SEARCH_ARGS[@]}" synthicate-search >/dev/null
log "search service on :$SEARCH_PORT"

# 2. MongoDB (optional local container)
BACKEND_ENV=(SEARCH_SERVICE_URL="http://localhost:$SEARCH_PORT" PORT="$BACKEND_PORT")
[[ -n "${CATALOG_ENFORCE:-}" ]] && BACKEND_ENV+=(CATALOG_ENFORCE="$CATALOG_ENFORCE")
if [[ "${DJ_LOCAL_MONGO:-}" == 1 ]]; then
  docker rm -f "$MONGO_CTR" >/dev/null 2>&1 || true
  docker run -d --rm --name "$MONGO_CTR" -p "$MONGO_PORT:27017" mongo:8 >/dev/null
  BACKEND_ENV+=(MONGO_URI="mongodb://localhost:$MONGO_PORT" MONGO_DB=synthicate_dev)
  log "local MongoDB on :$MONGO_PORT (data is thrown away)"
elif [[ ! -f "$ROOT/backend/.env" && -z "${MONGO_URI:-}" ]]; then
  log "no backend/.env and no MONGO_URI: create backend/.env (see backend/.env.example) or use DJ_LOCAL_MONGO=1"
  exit 1
fi

# 3. Backend (built to a binary so Ctrl-C stops the real process, not just `go run`)
log "building backend…"
(cd "$ROOT/backend" && go build -o bin/server ./cmd/server)
(cd "$ROOT/backend" && exec env "${BACKEND_ENV[@]}" ./bin/server) &
PIDS+=($!)
wait_for "http://localhost:$BACKEND_PORT/api/health" backend
log "backend on :$BACKEND_PORT"

# 4. Frontend
[[ -d "$ROOT/frontend/node_modules" ]] || (cd "$ROOT/frontend" && npm install --no-fund --no-audit)
# exec the vite binary directly (not `npm run`), so the PID we kill is vite itself.
(cd "$ROOT/frontend" && VITE_BACKEND_URL="http://localhost:$BACKEND_PORT" exec ./node_modules/.bin/vite --port "$FRONTEND_PORT" --strictPort) &
PIDS+=($!)

log "ready → guests http://localhost:$FRONTEND_PORT/ · host http://localhost:$FRONTEND_PORT/host   (Ctrl-C to stop)"
wait
