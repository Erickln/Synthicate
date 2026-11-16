#!/usr/bin/env bash
# Connect your YouTube Music account so autoplay follows YOUR taste (your mixes, your likes)
# instead of the radio of whatever a guest requested. One time, about 2 minutes.
#
#   ./scripts/connect-ytmusic.sh            # connect (or reconnect after signing out)
#   ./scripts/connect-ytmusic.sh --remove   # disconnect (deletes the saved login)
#
# It saves search-service/.auth/browser.json: your browser's request headers, which act like a
# login cookie for YouTube Music. That file is gitignored and only ever read by the search
# service on this PC. Never paste those headers into a chat or commit them.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
AUTH_DIR="$ROOT/search-service/.auth"
AUTH_FILE="$AUTH_DIR/browser.json"
c_pink=$'\033[1;35m' c_green=$'\033[1;32m' c_bold=$'\033[1m' c_off=$'\033[0m'
log() { printf '%s[ytmusic]%s %s\n' "$c_pink" "$c_off" "$*"; }

if [[ "${1:-}" == "--remove" ]]; then
  rm -f "$AUTH_FILE"
  log "disconnected. Autoplay uses song radio again (restart the party)."
  exit 0
fi

command -v docker >/dev/null 2>&1 || { echo "Docker is required." >&2; exit 1; }
mkdir -p "$AUTH_DIR"
chmod 700 "$AUTH_DIR"
log "building the search-service image…"
docker build -q -t synthicate-search "$ROOT/search-service" >/dev/null

cat <<EOF

${c_bold}Copy a YouTube Music login that lasts (about 3 minutes):${c_off}
  Chrome replaces the login cookies of a normal window within minutes, which breaks a copied
  login. A private window that you close right after copying keeps it working much longer.

  1. Open a ${c_bold}new Incognito window${c_off}: in Chrome press ${c_bold}Ctrl+Shift+N${c_off}.
  2. In that window go to ${c_bold}https://music.youtube.com${c_off} and ${c_bold}sign in${c_off} to YOUR account.
  3. Press ${c_bold}F12${c_off} -> ${c_bold}Network${c_off} tab. Type ${c_bold}browse${c_off} in the filter box.
  4. Click ${c_bold}Library${c_off} in YouTube Music so a request named "browse" appears in the list.
  5. Click that request -> ${c_bold}Headers${c_off} -> scroll to ${c_bold}Request Headers${c_off}. Select everything in
     that section (from the first line down to the last one) and copy it (Ctrl+C).
  6. Paste it below ${c_bold}(here in this terminal only, never in a chat)${c_off}, press Enter, then ${c_bold}Ctrl-D${c_off}.
  7. ${c_bold}Close the Incognito window${c_off} with the X. Do ${c_bold}not${c_off} click "Sign out" (that ends the login).

EOF

docker run -it --rm --user "$(id -u):$(id -g)" -e HOME=/tmp -v "$AUTH_DIR:/auth" synthicate-search \
  ytmusicapi browser --file /auth/browser.json
chmod 600 "$AUTH_FILE"

log "checking the login…"
# Drop header lines Chrome adds that break signed-in requests (e.g. content-encoding), then verify.
if docker run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp -v "$AUTH_DIR:/auth" synthicate-search python -c '
import json
from app.main import clean_auth_headers
from ytmusicapi import YTMusic
headers = clean_auth_headers(json.load(open("/auth/browser.json")))
json.dump(headers, open("/auth/browser.json", "w"), indent=2, sort_keys=True)
y = YTMusic(auth=headers)
liked = y.get_liked_songs(limit=5).get("tracks") or []
print(f"signed in: {len(liked)}+ liked songs visible")
'; then
  chmod 600 "$AUTH_FILE" # a login: readable by you only
  printf '%s[ytmusic]%s %sconnected.%s Restart the party (./scripts/party.sh): autoplay now follows your account.\n' "$c_pink" "$c_off" "$c_green" "$c_off"
else
  rm -f "$AUTH_FILE"
  log "that didn't work (wrong or incomplete headers?). Nothing was saved; run this again."
  exit 1
fi
