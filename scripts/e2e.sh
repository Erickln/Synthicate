#!/usr/bin/env bash
# Automated acceptance tests: starts the local stack on a throwaway MongoDB (never Atlas), runs every
# frontend/e2e/*.e2e.mjs browser test (Host view, Guest view), then tears everything down.
#
#   ./scripts/e2e.sh            # all tests; exit code 0 = all checks passed
#   ./scripts/e2e.sh guest      # only tests whose file name contains "guest"
#
# Needs: Docker, Go, Node, and a Playwright Chromium (`cd frontend && npx playwright install chromium`
# if none is cached). Uses its own ports (15173, 18080, 18001, 27029) and container names, so it
# doesn't collide with ./scripts/dev.sh or other apps.
set -euo pipefail

export FRONTEND_PORT="${E2E_FRONTEND_PORT:-15173}" BACKEND_PORT="${E2E_BACKEND_PORT:-18080}"
export SEARCH_PORT="${E2E_SEARCH_PORT:-18001}" MONGO_PORT="${E2E_MONGO_PORT:-27029}"
export SEARCH_CTR=syn-search-e2e MONGO_CTR=syn-mongo-e2e
# The host suite queues a fake video ID to test the "unplayable video" path, which the YouTube
# Music catalog check would reject; that check is covered by the Go tests instead.
export CATALOG_ENFORCE=0
# Deterministic runs: never use a connected YouTube Music account; a test co-host name.
export DJ_NO_YTM_AUTH=1 COHOST_NICKNAME=e2e-cohost-name

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LOG="$ROOT/frontend/e2e/artifacts/stack.log"
mkdir -p "$ROOT/frontend/e2e/artifacts"

log() { printf '\033[1;36m[e2e]\033[0m %s\n' "$*"; }

for port in "$FRONTEND_PORT" "$BACKEND_PORT" "$SEARCH_PORT" "$MONGO_PORT"; do
  if (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null; then
    log "port $port is already in use; set E2E_*_PORT to free ports (see top of this script)."
    exit 1
  fi
done

log "building wsclient…"
(cd "$ROOT/backend" && go build -o bin/wsclient ./cmd/wsclient)
[[ -d "$ROOT/frontend/node_modules" ]] || (cd "$ROOT/frontend" && npm install --no-fund --no-audit)

log "starting stack (local MongoDB)… logs: $LOG"
DJ_LOCAL_MONGO=1 bash "$ROOT/scripts/dev.sh" >"$LOG" 2>&1 &
STACK_PID=$!
stop_stack() {
  kill -TERM "$STACK_PID" 2>/dev/null || true
  wait "$STACK_PID" 2>/dev/null || true
}
trap stop_stack EXIT

for _ in $(seq 1 120); do
  curl -sf "http://localhost:$FRONTEND_PORT/api/health" >/dev/null 2>&1 && break
  kill -0 "$STACK_PID" 2>/dev/null || { log "stack failed to start; see $LOG"; tail -20 "$LOG"; exit 1; }
  sleep 1
done
curl -sf "http://localhost:$FRONTEND_PORT/api/health" >/dev/null || { log "stack not healthy after 120s; see $LOG"; exit 1; }
log "stack ready, running browser test…"

STATUS=0
FAILED=()
for test in "$ROOT"/frontend/e2e/*.e2e.mjs; do
  name="$(basename "$test" .e2e.mjs)"
  [[ -n "${1:-}" && "$name" != *"$1"* ]] && continue
  if ! (cd "$ROOT/frontend" && BASE="http://localhost:$FRONTEND_PORT" WS_URL="ws://localhost:$BACKEND_PORT/ws" \
    WSCLIENT="$ROOT/backend/bin/wsclient" OUT="$ROOT/frontend/e2e/artifacts" node "e2e/$name.e2e.mjs"); then
    STATUS=1
    FAILED+=("$name")
  fi
done
[[ $STATUS -eq 0 ]] && log "ALL PASSED" || log "FAILED: ${FAILED[*]} (stack log: $LOG)"
exit $STATUS
