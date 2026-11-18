#!/usr/bin/env bash
# Run a Synthicate party from this PC, shared with friends through a Cloudflare quick tunnel.
#
#   ./scripts/party.sh               # build, start everything, open the tunnel, open the Host page
#   ./scripts/party.sh --no-tunnel   # local only (no public URL)
#   ./scripts/party.sh --no-open     # don't open the browser
#   ./scripts/party.sh --reset-data  # wipe saved rooms (the MongoDB volume) before starting
#   ./scripts/party.sh --new-tunnel  # get a new public link instead of reusing the last one
#   ./scripts/party.sh --stop-tunnel # close the kept public link and exit
#
# Works on Windows (WSL2) and on plain Linux / macOS. Ctrl-C (or closing the terminal) stops the
# party in a few seconds and keeps the Cloudflare tunnel, so the next party reuses the same public
# link. If an earlier party was force-stopped, its leftovers are cleaned up on the next start.
# Rooms are kept in the Docker volume "synthicate-mongo".
# Ports (override with env): PARTY_PORT=8090 PARTY_MONGO_PORT=27018 PARTY_SEARCH_PORT=8002
# WSL: PARTY_WSL_IP=1 serves the Host page on this VM's address instead of localhost.
# Discord status: set DISCORD_CLIENT_ID in party.local.env (see the README); it works from WSL
# (Discord on Windows), Windows (Git Bash), Linux and macOS.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# PARTY_INSTANCE=name runs a second, fully separate party (own containers, volume, run dir and
# ports: 18090 / 28018 / 18002 unless set), used to test this script without touching the real party.
SFX="${PARTY_INSTANCE:+-$PARTY_INSTANCE}"
if [[ -n "$SFX" ]]; then
  PORT="${PARTY_PORT:-18090}" MONGO_PORT="${PARTY_MONGO_PORT:-28018}" SEARCH_PORT="${PARTY_SEARCH_PORT:-18002}"
else
  PORT="${PARTY_PORT:-8090}" MONGO_PORT="${PARTY_MONGO_PORT:-27018}" SEARCH_PORT="${PARTY_SEARCH_PORT:-8002}"
fi
MONGO_CTR="syn-mongo-party$SFX"
SEARCH_CTR="syn-search-party$SFX"
VOLUME="synthicate-mongo$SFX"
RUN_DIR="$ROOT/.party$SFX" # logs + pid files; also the backend's working dir, so backend/.env (Atlas) is NOT loaded
LEGACY_CTRS=()             # containers from before the rename
[[ -z "$SFX" ]] && LEGACY_CTRS=(dj-search-party dj-mongo-party)
TUNNEL=1 OPEN=1 RESET=0 NEW_TUNNEL=0 STOP_TUNNEL=0

for arg in "$@"; do
  case "$arg" in
    --no-tunnel) TUNNEL=0 ;;
    --no-open) OPEN=0 ;;
    --reset-data) RESET=1 ;;
    --new-tunnel) NEW_TUNNEL=1 ;;
    --stop-tunnel) STOP_TUNNEL=1 ;;
    -h | --help) sed -n '2,15p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "unknown option: $arg (see --help)"; exit 2 ;;
  esac
done

c_pink=$'\033[1;35m' c_green=$'\033[1;32m' c_red=$'\033[1;31m' c_dim=$'\033[2m' c_off=$'\033[0m'
log() { printf '%s[party]%s %s\n' "$c_pink" "$c_off" "$*"; }
warn() { printf '%s[party]%s %swarning:%s %s\n' "$c_pink" "$c_off" "$c_red" "$c_off" "$*"; }
die() { printf '%s[party]%s %s\n' "$c_red" "$c_off" "$*" >&2; exit 1; }
mkdir -p "$RUN_DIR"

# ---- Platform -------------------------------------------------------------------------------
# WSL2: the browser runs on Windows and reaches this Linux VM through WSL's localhost forwarding.
IS_WSL=0 WSL_NET=""
if grep -qi microsoft /proc/sys/kernel/osrelease 2>/dev/null || [[ -n "${WSL_DISTRO_NAME:-}" ]]; then
  IS_WSL=1
  WSL_NET="$(wslinfo --networking-mode 2>/dev/null | tr -d '\r' || true)"
  WSL_NET="${WSL_NET:-nat}"
fi
# Where Discord (for the Discord status) and the browser run: wsl (Windows apps), linux, macos,
# or windows (Git Bash / MSYS).
OS_KIND=linux
case "$(uname -s 2>/dev/null)" in
  Darwin) OS_KIND=macos ;;
  MINGW* | MSYS* | CYGWIN*) OS_KIND=windows ;;
esac
[[ $IS_WSL == 1 ]] && OS_KIND=wsl
proc_cmd() { ps -p "$1" -o command= 2>/dev/null || true; } # portable (Linux, macOS)
# PIDs listening on a TCP port (empty if unknown, e.g. ports published by Docker).
port_pids() {
  if command -v ss >/dev/null 2>&1; then
    ss -ltnpH "sport = :$1" 2>/dev/null | grep -oE 'pid=[0-9]+' | cut -d= -f2 | sort -u
  elif command -v lsof >/dev/null 2>&1; then
    lsof -nP -iTCP:"$1" -sTCP:LISTEN -t 2>/dev/null | sort -u
  fi
}
port_busy() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }
# TERM, wait up to 5 s, then KILL.
kill_wait() {
  local pid="$1"
  kill "$pid" 2>/dev/null || return 0
  for _ in $(seq 1 20); do
    kill -0 "$pid" 2>/dev/null || return 0
    sleep 0.25
  done
  kill -9 "$pid" 2>/dev/null || true
}
open_url() {
  local url="$1" opener
  if [[ $IS_WSL == 1 ]]; then
    for opener in wslview explorer.exe; do
      command -v "$opener" >/dev/null 2>&1 && { "$opener" "$url" >/dev/null 2>&1 || true; return; }
    done
  fi
  for opener in xdg-open open; do
    command -v "$opener" >/dev/null 2>&1 && { "$opener" "$url" >/dev/null 2>&1 || true; return; }
  done
}
# WSL only: can a Windows browser reach this URL? (asks Windows itself through PowerShell)
windows_reaches() {
  [[ $IS_WSL == 1 ]] && command -v powershell.exe >/dev/null 2>&1 || return 1
  timeout 20 powershell.exe -NoProfile -NonInteractive -Command \
    "try { (Invoke-WebRequest '$1' -UseBasicParsing -TimeoutSec 6).StatusCode } catch { 0 }" 2>/dev/null | tr -d '\r' | grep -q '^200$'
}
wsl_ip() { hostname -I 2>/dev/null | awk '{print $1}'; }

# ---- Kept tunnel (survives Ctrl-C so the public link stays the same) ------------------------
TUNNEL_PID_FILE="$RUN_DIR/tunnel.pid" TUNNEL_URL_FILE="$RUN_DIR/tunnel.url" TUNNEL_PORT_FILE="$RUN_DIR/tunnel.port"
tunnel_pid() { cat "$TUNNEL_PID_FILE" 2>/dev/null || true; }
tunnel_alive() {
  local pid
  pid="$(tunnel_pid)"
  [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null && [[ "$(proc_cmd "$pid")" == *cloudflared* ]]
}
stop_tunnel() {
  if tunnel_alive; then kill "$(tunnel_pid)" 2>/dev/null || true; fi
  rm -f "$TUNNEL_PID_FILE" "$TUNNEL_URL_FILE" "$TUNNEL_PORT_FILE"
}
# Starts a quick tunnel in its own session and sets PUBLIC_URL. It's disowned, so stopping the
# party never waits for it.
start_tunnel() {
  log "opening a Cloudflare quick tunnel…"
  # Its own session, so Ctrl-C / closing the terminal doesn't reach it. Started directly (not via a
  # function) so $! is cloudflared itself.
  local args=(tunnel --no-autoupdate --url "http://localhost:$PORT")
  if command -v setsid >/dev/null 2>&1; then
    setsid cloudflared "${args[@]}" >"$RUN_DIR/cloudflared.log" 2>&1 </dev/null &
  elif command -v python3 >/dev/null 2>&1; then # macOS has no setsid
    python3 -c 'import os, sys; os.setsid(); os.execvp(sys.argv[1], sys.argv[1:])' cloudflared "${args[@]}" >"$RUN_DIR/cloudflared.log" 2>&1 </dev/null &
  else
    cloudflared "${args[@]}" >"$RUN_DIR/cloudflared.log" 2>&1 </dev/null &
  fi
  echo $! >"$TUNNEL_PID_FILE"
  disown $! 2>/dev/null || true
  PUBLIC_URL=""
  for _ in $(seq 1 60); do
    PUBLIC_URL="$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' "$RUN_DIR/cloudflared.log" | head -1 || true)"
    [[ -n "$PUBLIC_URL" ]] && break
    tunnel_alive || break
    sleep 0.5
  done
  if [[ -z "$PUBLIC_URL" ]]; then
    tail -15 "$RUN_DIR/cloudflared.log" >&2
    stop_tunnel
    die "couldn't get a tunnel URL (see $RUN_DIR/cloudflared.log). Try again, or run with --no-tunnel."
  fi
  echo "$PUBLIC_URL" >"$TUNNEL_URL_FILE"
  echo "$PORT" >"$TUNNEL_PORT_FILE"
}

# ---- Discord status (Rich Presence) ---------------------------------------------------------
# Needs DISCORD_CLIENT_ID (the Discord application's ID) in party.local.env or the environment.
DISCORD_CLIENT_ID="${DISCORD_CLIENT_ID:-$(grep -E '^DISCORD_CLIENT_ID=' "$ROOT/party.local.env" 2>/dev/null | tail -1 | cut -d= -f2- | tr -d '\r" ' || true)}"
PRESENCE_PIDS_FILE="$RUN_DIR/presence.pids"
# Stops the helper(s). The feeder goes first, so on WSL the Windows side reads EOF and clears the
# Discord status itself before exiting.
stop_presence() {
  local pid
  for pid in $(cat "$PRESENCE_PIDS_FILE" 2>/dev/null || true); do
    [[ "$(proc_cmd "$pid")" == *presence* ]] || continue
    for _ in $(seq 1 12); do kill -0 "$pid" 2>/dev/null || break; sleep 0.25; done # let it clear the status
    kill_wait "$pid"
  done
  rm -f "$PRESENCE_PIDS_FILE" "$RUN_DIR/presence.fifo"
}
build_presence() {
  [[ -n "$DISCORD_CLIENT_ID" ]] || return 0
  case "$OS_KIND" in
    wsl)
      (cd "$ROOT/backend" && go build -o bin/presence ./cmd/presence && GOOS=windows GOARCH=amd64 go build -o bin/presence.exe ./cmd/presence) || die "Discord status helper build failed"
      ;;
    windows) (cd "$ROOT/backend" && go build -o bin/presence.exe ./cmd/presence) || die "Discord status helper build failed" ;;
    *) (cd "$ROOT/backend" && go build -o bin/presence ./cmd/presence) || die "Discord status helper build failed" ;;
  esac
}
start_presence() {
  if [[ -z "$DISCORD_CLIENT_ID" ]]; then
    log "${c_dim}Discord status: off (add DISCORD_CLIENT_ID to party.local.env, see the README)${c_off}"
    return
  fi
  local url="http://127.0.0.1:$PORT" bin="$ROOT/backend/bin" feed_pid app_pid
  : >"$RUN_DIR/presence.log"
  case "$OS_KIND" in
    wsl)
      # Discord runs on Windows: a Windows build talks to its pipe, fed by a Linux poller through a
      # FIFO (no network needed between Windows and WSL).
      if ! timeout 15 powershell.exe -NoProfile -NonInteractive -Command 'if (Test-Path "\\.\pipe\discord-ipc-0") { "yes" }' 2>/dev/null | grep -q yes; then
        warn "Discord isn't running on Windows: start it and your status shows up within 15 s."
      fi
      rm -f "$RUN_DIR/presence.fifo"
      mkfifo "$RUN_DIR/presence.fifo"
      "$bin/presence.exe" -mode discord -client-id "$DISCORD_CLIENT_ID" <"$RUN_DIR/presence.fifo" >>"$RUN_DIR/presence.log" 2>&1 &
      app_pid=$!
      "$bin/presence" -mode feed -url "$url" >"$RUN_DIR/presence.fifo" 2>>"$RUN_DIR/presence.log" &
      feed_pid=$!
      echo "$feed_pid $app_pid" >"$PRESENCE_PIDS_FILE"
      ;;
    windows)
      "$bin/presence.exe" -mode direct -url "$url" -client-id "$DISCORD_CLIENT_ID" >>"$RUN_DIR/presence.log" 2>&1 &
      echo $! >"$PRESENCE_PIDS_FILE"
      ;;
    *)
      "$bin/presence" -mode direct -url "$url" -client-id "$DISCORD_CLIENT_ID" >>"$RUN_DIR/presence.log" 2>&1 &
      echo $! >"$PRESENCE_PIDS_FILE"
      ;;
  esac
  log "Discord status: on ($OS_KIND; log: $RUN_DIR/presence.log)"
}

if [[ $STOP_TUNNEL == 1 ]]; then
  if tunnel_alive; then stop_tunnel; log "public link closed"; else stop_tunnel; log "no kept public link"; fi
  exit 0
fi

# ---- 1. Pre-flight ---------------------------------------------------------------------------
need() { command -v "$1" >/dev/null 2>&1 || die "$1 is not installed. $2"; }
if [[ $IS_WSL == 1 ]]; then
  need docker "Install Docker Desktop on Windows and turn on its WSL integration for this distro."
else
  need docker "Install Docker Engine (Linux) or Docker Desktop (macOS)."
fi
need go "Install Go: https://go.dev/dl/"
need node "Install Node.js 20+: https://nodejs.org/"
need npm "It comes with Node.js."
need curl "Install curl (e.g. sudo apt install curl)."
if [[ $TUNNEL == 1 ]]; then
  need cloudflared "Install it: https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/ (or use --no-tunnel)."
fi
if ! docker info >/dev/null 2>&1; then
  if [[ $IS_WSL == 1 ]]; then die "Docker isn't running. Start Docker Desktop on Windows and try again."; fi
  die "Docker isn't running. Start it (e.g. sudo systemctl start docker) and try again."
fi

# Leftovers of a party that was force-stopped (terminal closed, killed): its backend may still
# hold the port and its containers keep theirs. They're ours, so clean them up instead of failing.
leftovers=0
# Backends other parties (PARTY_INSTANCE) started: never ours to stop, even if they hold our port.
others=" "
for f in "$ROOT"/.party*/backend.pid; do
  [[ -f "$f" && "$f" != "$RUN_DIR/backend.pid" ]] && others+="$(tr '\n' ' ' <"$f") "
done
for pid in $(cat "$RUN_DIR/backend.pid" 2>/dev/null || true) $(port_pids "$PORT"); do
  if [[ "$others" == *" $pid "* ]] && kill -0 "$pid" 2>/dev/null; then
    die "port $PORT is used by another running party (pid $pid). Stop it first, or use other ports (PARTY_PORT=…)."
  fi
  if [[ "$(proc_cmd "$pid")" == "$ROOT/backend/bin/server"* ]]; then
    kill_wait "$pid"
    leftovers=1
  fi
done
rm -f "$RUN_DIR/backend.pid"
if [[ -s "$PRESENCE_PIDS_FILE" ]]; then stop_presence; leftovers=1; fi
for ctr in "$SEARCH_CTR" "$MONGO_CTR" ${LEGACY_CTRS[@]+"${LEGACY_CTRS[@]}"}; do
  if [[ -n "$(docker ps -aq --filter "name=^/${ctr}$" 2>/dev/null)" ]]; then
    docker rm -f "$ctr" >/dev/null 2>&1 || true
    leftovers=1
  fi
done
[[ $leftovers == 1 ]] && log "cleaned up a previous party that didn't stop properly"

for p in "$PORT" "$MONGO_PORT" "$SEARCH_PORT"; do
  if port_busy "$p"; then
    holder=""
    for pid in $(port_pids "$p"); do holder="$(proc_cmd "$pid" | cut -c1-80) (pid $pid)"; done
    die "port $p is already in use${holder:+ by $holder}. Stop that, or pick other ports, e.g. PARTY_PORT=8091 ./scripts/party.sh"
  fi
done

# ---- cleanup (Ctrl-C, closing the terminal, errors) --------------------------------------------
BACKEND_PID="" STOPPING=0
cleanup() {
  [[ $STOPPING == 1 ]] && return
  STOPPING=1
  trap '' INT TERM HUP # a second Ctrl-C can't cut the (few seconds) cleanup short and leave leftovers
  echo
  log "stopping the party…"
  stop_presence # clears the Discord status
  [[ -n "$BACKEND_PID" ]] && kill_wait "$BACKEND_PID"
  rm -f "$RUN_DIR/backend.pid"
  docker stop -t 2 "$SEARCH_CTR" "$MONGO_CTR" >/dev/null 2>&1 || true
  log "stopped. Rooms are saved (use --reset-data to wipe them)."
  if tunnel_alive; then
    log "the public link stays open for next time: $(cat "$TUNNEL_URL_FILE" 2>/dev/null) (--stop-tunnel closes it)"
  fi
}
trap cleanup EXIT
trap 'exit 130' INT TERM
trap 'exit 129' HUP

if [[ $RESET == 1 ]]; then
  docker rm -f "$MONGO_CTR" >/dev/null 2>&1 || true
  docker volume rm "$VOLUME" >/dev/null 2>&1 && log "saved rooms wiped" || log "no saved rooms to wipe"
fi

# ---- 2. Build --------------------------------------------------------------------------------
log "building the app…"
[[ -d "$ROOT/frontend/node_modules" ]] || (cd "$ROOT/frontend" && npm ci --no-fund --no-audit --loglevel=error)
(cd "$ROOT/frontend" && npm run build --silent >"$RUN_DIR/frontend-build.log" 2>&1) || { tail -20 "$RUN_DIR/frontend-build.log"; die "frontend build failed"; }
(cd "$ROOT/backend" && go build -o bin/server ./cmd/server) || die "backend build failed"
build_presence
docker build -q -t synthicate-search "$ROOT/search-service" >/dev/null || die "search-service image build failed"

# ---- 3. Services (bound to 127.0.0.1 only) ---------------------------------------------------
docker run -d --rm --name "$MONGO_CTR" -p "127.0.0.1:$MONGO_PORT:27017" -v "$VOLUME:/data/db" mongo:8 >/dev/null
# A connected YouTube Music account (./scripts/connect-ytmusic.sh) makes autoplay follow your taste.
SEARCH_ARGS=()
if [[ -f "$ROOT/search-service/.auth/browser.json" ]]; then
  SEARCH_ARGS=(--user "$(id -u):$(id -g)" -e HOME=/tmp -v "$ROOT/search-service/.auth:/auth:ro" -e YTM_AUTH_FILE=/auth/browser.json)
fi
docker run -d --rm --name "$SEARCH_CTR" -p "127.0.0.1:$SEARCH_PORT:8000" ${SEARCH_ARGS[@]+"${SEARCH_ARGS[@]}"} synthicate-search >/dev/null
if [[ ${#SEARCH_ARGS[@]} -gt 0 ]]; then
  # Does YouTube still accept the saved login? (it expires; then likes and personal autoplay stop)
  account=""
  for _ in $(seq 1 30); do
    account="$(curl -sf -m 15 "http://127.0.0.1:$SEARCH_PORT/account" 2>/dev/null || true)"
    [[ -n "$account" ]] && break
    sleep 0.5
  done
  if [[ "$account" == *'"valid":false'* ]]; then
    warn "your YouTube Music login expired: likes and personal autoplay are off. Run ./scripts/connect-ytmusic.sh, then start the party again."
  else
    log "YouTube Music account connected: autoplay follows your taste"
  fi
else
  log "no YouTube Music account connected (autoplay uses song radio; see ./scripts/connect-ytmusic.sh)"
fi
log "database and search service started"

# ---- 4. Tunnel -------------------------------------------------------------------------------
PUBLIC_URL="" REUSED_TUNNEL=0
if [[ $TUNNEL == 1 ]]; then
  [[ $NEW_TUNNEL == 1 ]] && stop_tunnel
  if tunnel_alive && [[ "$(cat "$TUNNEL_PORT_FILE" 2>/dev/null)" == "$PORT" && -s "$TUNNEL_URL_FILE" ]]; then
    PUBLIC_URL="$(cat "$TUNNEL_URL_FILE")"
    REUSED_TUNNEL=1
    log "reusing the public link from last time"
  else
    stop_tunnel
    start_tunnel
  fi
fi

# ---- 5. Backend (serves the built app + /api + /ws on one port) -----------------------------
BIND_ADDR=127.0.0.1 EXTRA_ORIGIN="" HOST_BASE="http://localhost:$PORT"
BASE_ENV=(
  PORT="$PORT"
  HOST_ONLY_ROOMS=1
  STATIC_DIR="$ROOT/frontend/dist"
  MONGO_URI="mongodb://127.0.0.1:$MONGO_PORT"
  MONGO_DB=synthicate
  SEARCH_SERVICE_URL="http://127.0.0.1:$SEARCH_PORT"
)
# Local, gitignored party settings (see party.env.example). Only known keys; values never printed.
if [[ -f "$ROOT/party.local.env" ]]; then
  while IFS='=' read -r key value; do
    value="${value%$'\r'}"
    value="${value#\"}" value="${value%\"}"
    case "$key" in
      COHOST_NICKNAME | AUTOPLAY_SOURCE) [[ -n "$value" ]] && BASE_ENV+=("$key=$value") ;;
    esac
  done < <(grep -E '^[A-Z_]+=' "$ROOT/party.local.env" || true)
  log "loaded party.local.env"
  cohost="$(grep -E '^COHOST_NICKNAME=' "$ROOT/party.local.env" | tail -1 | cut -d= -f2- | tr -d '\r"' || true)"
  if [[ -n "$cohost" && ${#cohost} -lt 10 ]]; then
    warn "COHOST_NICKNAME is short. It works like a password (anyone who guesses it gets host powers): use 10 or more characters."
  fi
  unset cohost
fi
# Starts the backend (current PUBLIC_URL, bind address and extra origin) and waits until healthy.
start_backend() {
  local env=("${BASE_ENV[@]}" BIND_ADDR="$BIND_ADDR")
  if [[ -n "$PUBLIC_URL" || -n "$EXTRA_ORIGIN" ]]; then
    local origins="http://localhost:$PORT,http://127.0.0.1:$PORT"
    [[ -n "$PUBLIC_URL" ]] && origins="$PUBLIC_URL,$origins"
    [[ -n "$EXTRA_ORIGIN" ]] && origins="$origins,$EXTRA_ORIGIN"
    env+=(ALLOWED_ORIGINS="$origins")
    [[ -n "$PUBLIC_URL" ]] && env+=(PUBLIC_URL="$PUBLIC_URL")
  fi
  (cd "$RUN_DIR" && exec env "${env[@]}" "$ROOT/backend/bin/server") >>"$RUN_DIR/backend.log" 2>&1 &
  BACKEND_PID=$!
  echo "$BACKEND_PID" >"$RUN_DIR/backend.pid"
  for _ in $(seq 1 120); do
    curl -sf "http://localhost:$PORT/api/health" >/dev/null 2>&1 && break
    kill -0 "$BACKEND_PID" 2>/dev/null || { tail -15 "$RUN_DIR/backend.log" >&2; die "backend failed to start (see $RUN_DIR/backend.log)"; }
    sleep 0.5
  done
  curl -sf "http://localhost:$PORT/api/health" >/dev/null || die "backend not healthy (see $RUN_DIR/backend.log)"
}
restart_backend() {
  kill_wait "$BACKEND_PID"
  start_backend
}
: >"$RUN_DIR/backend.log"
start_backend

# WSL: make sure the Windows browser can actually reach the party. WSL's localhost forwarding
# sometimes stops working (after sleep, or a long uptime); then use this VM's own address, which
# in WSL's NAT mode only Windows can reach.
# PARTY_WSL_IP=1 forces the VM-address mode (also handy if localhost keeps breaking).
if [[ $IS_WSL == 1 ]]; then
  if [[ -z "${PARTY_WSL_IP:-}" ]] && windows_reaches "http://localhost:$PORT/api/health"; then
    :
  elif [[ "$WSL_NET" == nat && -n "$(wsl_ip)" ]]; then
    ip="$(wsl_ip)"
    if [[ -n "${PARTY_WSL_IP:-}" ]]; then
      log "PARTY_WSL_IP: serving the Host page on this WSL's address, http://$ip:$PORT"
    else
      warn "Windows can't reach WSL's localhost right now (WSL's port forwarding is down); using http://$ip:$PORT instead."
      log "${c_dim}(running 'wsl --shutdown' in Windows PowerShell and starting again brings localhost back)${c_off}"
    fi
    BIND_ADDR=0.0.0.0 EXTRA_ORIGIN="http://$ip:$PORT"
    restart_backend
    if windows_reaches "http://$ip:$PORT/api/health"; then
      HOST_BASE="http://$ip:$PORT"
    else
      warn "Windows can't reach http://$ip:$PORT either. Run 'wsl --shutdown' in Windows PowerShell, then start the party again."
    fi
  else
    warn "Windows can't reach localhost:$PORT. Run 'wsl --shutdown' in Windows PowerShell, then start the party again."
  fi
fi

if [[ -n "$PUBLIC_URL" ]]; then
  log "waiting for the tunnel to go live…"
  public_ok() { curl -sf -m 5 "$PUBLIC_URL/api/health" >/dev/null 2>&1; }
  if [[ $REUSED_TUNNEL == 1 ]]; then
    for _ in $(seq 1 15); do public_ok && break; sleep 1; done
    if ! public_ok; then
      log "last time's public link stopped working; opening a new one"
      stop_tunnel
      start_tunnel
      restart_backend
    fi
  fi
  for _ in $(seq 1 60); do
    public_ok && break
    sleep 1
  done
  public_ok || warn "the tunnel URL isn't reachable yet; it usually comes up within a minute."
fi

start_presence

# ---- 6. Ready --------------------------------------------------------------------------------
HOST_URL="$HOST_BASE/host"
echo
printf '  %s🎉 Synthicate party is running%s\n\n' "$c_green" "$c_off"
printf '  Host (open on this PC, signed in to YouTube Premium):  %s\n' "$HOST_URL"
if [[ -n "$PUBLIC_URL" ]]; then
  printf '  Friends join at:  %s%s/%s   (the QR code on the Host screen points here)\n' "$c_green" "$PUBLIC_URL" "$c_off"
else
  printf '  %sNo tunnel (--no-tunnel): only this PC can join.%s\n' "$c_dim" "$c_off"
fi
printf '  %sLogs: %s · Ctrl-C to stop%s\n\n' "$c_dim" "$RUN_DIR" "$c_off"

[[ $OPEN == 1 ]] && open_url "$HOST_URL"

# Keep running until Ctrl-C or until the backend dies. A dropped tunnel only warns: the party
# keeps working on this PC, and the next run opens a new public link.
warned=0
while kill -0 "$BACKEND_PID" 2>/dev/null; do
  if [[ $TUNNEL == 1 && $warned == 0 ]] && ! tunnel_alive; then
    warn "the Cloudflare tunnel stopped; friends can't reach the party. Restart party.sh for a new link."
    warned=1
  fi
  sleep 2
done
log "${c_red}the backend exited unexpectedly${c_off}; see $RUN_DIR/backend.log"
exit 1
