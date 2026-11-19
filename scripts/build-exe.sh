#!/usr/bin/env bash
# Builds the standalone Windows app: a Synthicate folder with Synthicate.exe that runs a whole
# party on Windows, with no WSL or Docker needed afterwards. Run it here in WSL.
#
#   ./scripts/build-exe.sh                      # build into the folder from build.local.env
#   ./scripts/build-exe.sh --out 'D:\Tools'     # build into D:\Tools\Synthicate (and remember it)
#   ./scripts/build-exe.sh --with-login         # also copy your YouTube Music login into the app
#   ./scripts/build-exe.sh --skip-check         # don't run the self-check at the end
#
# Needs: WSL with Windows interop, Windows Python 3.12+ (the `py` launcher), Go, Node.js, curl,
# unzip. Downloads (cached, checksum-verified): MongoDB for Windows and cloudflared.
# Rebuilding keeps the app's settings (synthicate.env), data\ and auth\.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CONF="$ROOT/build.local.env"
c_pink=$'\033[1;35m' c_green=$'\033[1;32m' c_yellow=$'\033[1;33m' c_red=$'\033[1;31m' c_off=$'\033[0m'
log() { printf '%s[build-exe]%s %s\n' "$c_pink" "$c_off" "$*"; }
warn() { printf '%s[build-exe] %s%s\n' "$c_yellow" "$*" "$c_off" >&2; }
die() { printf '%s[build-exe] %s%s\n' "$c_red" "$*" "$c_off" >&2; exit 1; }

# Pinned downloads (official SHA-256 from the release pages / MongoDB's download feed).
MONGO_VERSION=8.0.37
MONGO_URL="https://fastdl.mongodb.org/windows/mongodb-windows-x86_64-$MONGO_VERSION.zip"
MONGO_SHA256=eb4d358ec2d67ef707d0864cc7dcd8c3720a1f1f947e01c156a24baf494e21c8
CLOUDFLARED_VERSION=2026.10.7
CLOUDFLARED_URL="https://github.com/cloudflare/cloudflared/releases/download/$CLOUDFLARED_VERSION/cloudflared-windows-amd64.exe"
CLOUDFLARED_SHA256=2493dbc168923bb3e59e5e7716f71deced92992eea9acd6e9d74f84ac7751343
PYINSTALLER_SPEC='pyinstaller>=6.10,<7'

OUT_PARENT="" WITH_LOGIN=0 CHECK=1
while [[ $# -gt 0 ]]; do
  case "$1" in
    --out) OUT_PARENT="${2:-}"; shift 2 ;;
    --with-login) WITH_LOGIN=1; shift ;;
    --skip-check) CHECK=0; shift ;;
    -h | --help) sed -n '2,13p' "$0"; exit 0 ;;
    *) die "unknown option $1 (see --help)" ;;
  esac
done

# ---- where to build ------------------------------------------------------------------------
if [[ -z "$OUT_PARENT" && -f "$CONF" ]]; then
  OUT_PARENT="$(grep -E '^SYN_EXE_DIR=' "$CONF" | tail -1 | cut -d= -f2- | tr -d '\r' | sed -e "s/^['\"]//" -e "s/['\"]\$//")"
fi
[[ -n "$OUT_PARENT" ]] || die "where should the app go? Run: ./scripts/build-exe.sh --out 'C:\\Apps'   (it's remembered in build.local.env)"
if ! grep -qsE "^SYN_EXE_DIR=" "$CONF" || [[ "$(grep -E '^SYN_EXE_DIR=' "$CONF" | tail -1 | cut -d= -f2- | tr -d "\r'\"")" != "$OUT_PARENT" ]]; then
  { grep -vsE '^SYN_EXE_DIR=' "$CONF" || true; printf "SYN_EXE_DIR='%s'\n" "$OUT_PARENT"; } >"$CONF.tmp" && mv "$CONF.tmp" "$CONF"
  log "remembered the folder in build.local.env"
fi

grep -qi microsoft /proc/version 2>/dev/null || die "run this in WSL (it builds a Windows app and uses Windows Python)."
for cmd in go npm curl unzip sha256sum wslpath cmd.exe; do command -v "$cmd" >/dev/null || die "missing $cmd"; done
command -v py.exe >/dev/null || die "Windows Python not found (the 'py' launcher). Install Python 3.12+ from python.org on Windows, then run this again."

winenv() { cmd.exe /d /c "echo %$1%" 2>/dev/null | tr -d '\r'; }
OUT_WIN="${OUT_PARENT%\\}\\Synthicate"
OUT="$(wslpath -u "$OUT_WIN")"
BUILD_WIN="$(winenv LOCALAPPDATA)\\Synthicate-build"
BUILD="$(wslpath -u "$BUILD_WIN")"
CACHE="$BUILD/cache"
mkdir -p "$CACHE" "$OUT" || die "can't create $OUT_WIN"
log "app folder: $OUT_WIN"

if tasklist.exe 2>/dev/null | tr -d '\r' | grep -qi '^Synthicate.exe'; then
  die "Synthicate.exe is running. Stop it (Ctrl-C in its window) and run this again."
fi

# ---- 1. the server, with the web app inside ------------------------------------------------
log "building the web app…"
[[ -d "$ROOT/frontend/node_modules" ]] || (cd "$ROOT/frontend" && npm ci --no-fund --no-audit --loglevel=error)
(cd "$ROOT/frontend" && npm run build --silent >/dev/null) || die "web app build failed (cd frontend && npm run build)"
rm -rf "$ROOT/backend/internal/webui/dist"
cp -r "$ROOT/frontend/dist" "$ROOT/backend/internal/webui/dist"
log "building Synthicate.exe…"
(cd "$ROOT/backend" && GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build -tags embedui -trimpath -ldflags "-s -w" -o "$BUILD/Synthicate.exe" ./cmd/synthicate) || die "Go build failed"

# ---- 2. the search service, packaged with Windows Python -----------------------------------
log "packaging the search service with Windows Python (first time: a few minutes)…"
rm -rf "$BUILD/search-src"
mkdir -p "$BUILD/search-src"
cp -r "$ROOT/search-service/app" "$ROOT/search-service/synthicate_search.py" "$ROOT/search-service/requirements.txt" "$BUILD/search-src/"
find "$BUILD/search-src" -name __pycache__ -prune -exec rm -rf {} +
VENV_PY="$BUILD/venv/Scripts/python.exe"
if [[ ! -x "$VENV_PY" ]]; then
  py.exe -3 -m venv "$BUILD_WIN\\venv" || die "couldn't create a Windows Python environment"
fi
"$VENV_PY" -m pip install --disable-pip-version-check -q -r "$BUILD_WIN\\search-src\\requirements.txt" "$PYINSTALLER_SPEC" || die "pip install failed"
(
  cd "$BUILD/search-src"
  "$VENV_PY" -m PyInstaller --noconfirm --clean --log-level WARN --onedir --console --name synthicate-search \
    --distpath "$BUILD_WIN\\dist" --workpath "$BUILD_WIN\\work" --specpath "$BUILD_WIN" \
    --paths "$BUILD_WIN\\search-src" --hidden-import app.main \
    --collect-submodules uvicorn --collect-data ytmusicapi \
    synthicate_search.py
) || die "packaging the search service failed"
[[ -x "$BUILD/dist/synthicate-search/synthicate-search.exe" ]] || die "the packaged search service is missing"

# ---- 3. MongoDB and cloudflared (pinned, verified) -----------------------------------------
fetch() { # url sha256 dest
  local url="$1" sum="$2" dest="$3"
  if [[ -f "$dest" ]] && echo "$sum  $dest" | sha256sum -c --status; then return 0; fi
  log "downloading $(basename "$dest")…"
  curl -fL --retry 3 -o "$dest.part" "$url" || die "download failed: $url"
  echo "$sum  $dest.part" | sha256sum -c --status || { rm -f "$dest.part"; die "checksum mismatch for $url (not installed)"; }
  mv "$dest.part" "$dest"
}
fetch "$MONGO_URL" "$MONGO_SHA256" "$CACHE/mongodb-$MONGO_VERSION.zip"
fetch "$CLOUDFLARED_URL" "$CLOUDFLARED_SHA256" "$CACHE/cloudflared-$CLOUDFLARED_VERSION.exe"
if [[ ! -f "$CACHE/mongod-$MONGO_VERSION.exe" ]]; then
  unzip -q -o -j "$CACHE/mongodb-$MONGO_VERSION.zip" '*/bin/mongod.exe' -d "$CACHE/mongod-x" || die "couldn't unpack mongod.exe"
  mv "$CACHE/mongod-x/mongod.exe" "$CACHE/mongod-$MONGO_VERSION.exe"
  rm -rf "$CACHE/mongod-x"
fi

# ---- 4. install ----------------------------------------------------------------------------
log "installing into $OUT_WIN…"
mkdir -p "$OUT/bin" "$OUT/data" "$OUT/logs" "$OUT/auth"
cp "$BUILD/Synthicate.exe" "$OUT/Synthicate.exe" || die "couldn't replace Synthicate.exe (is it running?)"
# Unchanged helpers are left alone: the public link's cloudflared keeps running between parties,
# and Windows doesn't let a running program's file be replaced.
install_helper() { # src dest
  cmp -s "$1" "$2" && return 0
  cp "$1" "$2" || die "couldn't replace $(basename "$2") (is it running? Synthicate.exe --stop-tunnel closes the public link)"
}
install_helper "$CACHE/mongod-$MONGO_VERSION.exe" "$OUT/bin/mongod.exe"
install_helper "$CACHE/cloudflared-$CLOUDFLARED_VERSION.exe" "$OUT/bin/cloudflared.exe"
rm -rf "$OUT/bin/search"
cp -r "$BUILD/dist/synthicate-search" "$OUT/bin/search"

if [[ ! -f "$OUT/synthicate.env" ]]; then
  {
    echo "# Synthicate settings (kept when the app is rebuilt). Restart Synthicate.exe after a change."
    echo "# COHOST_NICKNAME: a guest who joins with this nickname gets host powers (shown as \"Host\")."
    echo "# DISCORD_CLIENT_ID: your Discord application's ID, to show the music as your Discord status."
    echo "# AUTOPLAY_SOURCE: auto (your YouTube Music account when connected) or radio."
    echo "# TUNNEL: on/off (the public link). OPEN_BROWSER: on/off. APP_PORT / MONGO_PORT / SEARCH_PORT."
    if [[ -f "$ROOT/party.local.env" ]]; then
      grep -E '^(COHOST_NICKNAME|DISCORD_CLIENT_ID|AUTOPLAY_SOURCE)=' "$ROOT/party.local.env" | tr -d '\r' || true
    fi
  } | sed 's/$/\r/' >"$OUT/synthicate.env"
  log "created synthicate.env (from party.local.env)"
fi
if [[ $WITH_LOGIN == 1 ]]; then
  [[ -f "$ROOT/search-service/.auth/browser.json" ]] || die "--with-login: no saved login (run ./scripts/connect-ytmusic.sh first)"
  cp "$ROOT/search-service/.auth/browser.json" "$OUT/auth/browser.json"
  # A login is like a password: readable by your Windows user only (C:\ folders let all users read).
  cmd.exe /d /c "icacls \"$OUT_WIN\\auth\" /inheritance:r /grant:r \"%USERNAME%:(OI)(CI)F\" /Q && icacls \"$OUT_WIN\\auth\\browser.json\" /reset /Q" >/dev/null 2>&1 ||
    warn "couldn't make the login private to your Windows user (Synthicate.exe does it at start)"
  log "copied your YouTube Music login into the app"
fi
cat >"$OUT/README.txt" <<'EOF'
Synthicate for Windows
======================

Start a party:   double-click Synthicate.exe
                 (the Host page opens in your browser; friends use the link shown in the window)
Stop it:         Ctrl-C in its window, or close the window.

YouTube Music login (personal autoplay, likes):
                 open a terminal here and run:   Synthicate.exe connect
                 forget it:                      Synthicate.exe disconnect

Settings:        synthicate.env (co-host name, Discord status ID, autoplay, ports).
Public link:     it stays the same between parties. Synthicate.exe --stop-tunnel closes it,
                 Synthicate.exe --new-tunnel opens a new one, --no-tunnel runs without one.
Logs:            the logs folder.  Your parties are saved in data\.

Don't run this and the WSL party (./scripts/party.sh) at the same time: they use the same ports.
EOF
sed -i 's/$/\r/' "$OUT/README.txt"
log "installed: $(du -sh "$OUT" | cut -f1) in $OUT_WIN"

# ---- 5. self-check -------------------------------------------------------------------------
if [[ $CHECK == 1 ]]; then
  log "self-check (spare ports, separate data)…"
  (cd "$OUT" && ./Synthicate.exe --check) || die "the self-check failed (logs in $OUT_WIN\\logs)"
fi
printf '\n  %s✔ Synthicate for Windows is ready:%s %s\\Synthicate.exe\n\n' "$c_green" "$c_off" "$OUT_WIN"
