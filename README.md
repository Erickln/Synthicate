# Synthicate

Synthicate is a collaborative music jukebox where democracy meets music. Create a room, invite your friends, and let everyone search, vote, and influence what plays next. The crowd decides the beat, one vote at a time.

The host runs the party from their PC (ideal with YouTube Premium: no ads) and can stream that tab to Discord. Friends open one link (or scan the QR code), search YouTube Music, add songs and vote from their phone or computer, and by default **hear the music on their own device**, in sync with the host. The queue reorders live by votes, and autoplay keeps about 10 songs lined up.

## Run a party

**You need:** Docker (running), Go 1.26+, Node.js 20.19+, and [`cloudflared`](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/). No Cloudflare account is needed.

```bash
./scripts/party.sh
```

This builds the app, starts everything, opens a temporary public link through a Cloudflare quick tunnel, and opens the Host page in your browser:

```
  🎉 Synthicate party is running

  Host (open on this PC, signed in to YouTube Premium):  http://localhost:8090
  Friends join at:  https://<random-words>.trycloudflare.com
```

1. The Host page opens and the party starts by itself. If you see **"Click anywhere for sound"**, click once: browsers require it.
2. Friends open the **"Friends join at"** link or scan the QR code. No room code is needed. They hear the music on their own device (the volume slider or mute silences it), and each device has its own volume.
3. Optionally share the Host tab on Discord (Go Live). Friends listening on their own device should mute the stream.
4. Press **Ctrl-C** in the terminal to stop everything.

Notes:
- **The public link stays the same between parties.** Ctrl-C stops the party but keeps the Cloudflare tunnel running, so the next `./scripts/party.sh` reuses it. You get a new link only after restarting the PC/WSL, if Cloudflare drops it (a new one opens by itself), or with `--new-tunnel`. `./scripts/party.sh --stop-tunnel` closes it. The QR code on the Host screen always shows the current link.
- Rooms are saved between runs (Docker volume `synthicate-mongo`). `./scripts/party.sh --reset-data` wipes them.
- `--no-tunnel` runs local-only. `--no-open` doesn't open the browser. Ports can be changed with `PARTY_PORT`, `PARTY_MONGO_PORT` and `PARTY_SEARCH_PORT`.
- While the party runs, anyone with the link can join. Stop the script when the party is over.
- The screen is split in two, made for a half-width browser window. **Left:** Now Playing and your controls (skip, pause, restart, lock, clear queue, QR code, copy link, end party, songs per person, music videos on/off, playlist import). **Right:** the queue, with the people list under it. **Hide** the people list to give the queue more room.
- Host shortcuts: `A` add song · `S` skip · `R` restart song · `P` pause · `L` lock queue · `Q` show/hide QR (hidden by default) · `H` clean stream (hides the toolbar, controls and buttons).
- **Add songs (host):** type in the search box under the controls (or press `A`), or paste a playlist / song link there and press **Import**.
- **Play now (host):** hover a song in the queue and press ▶ to play it right away.
- **Lyrics:** press **Lyrics** above the queue. Choose **All lyrics** or **Current line**, drag the panel's bottom edge to resize it. Lyrics come from YouTube Music, or from LRCLIB (lrclib.net) when YouTube Music has none; not every song has lyrics, and the current-line mode needs timed lyrics.
- If the terminal or the host page says your **YouTube Music login expired**, run `./scripts/connect-ytmusic.sh` again and restart the party (likes and personal autoplay need it).
- **Played songs:** "Played" above the queue lists the songs that already played. Open it to **Add again** a song (it counts as your request) or, as the host, **Play now**.
- **Crossfade:** the ⇄ Crossfade slider under the volume blends each song into the next (up to 12 seconds; all the way left is **Off**, the default). Each device has its own setting. On the host, the next song starts that many seconds early; a guest's blend can only be as long as the host's (a soft fade-in when the host has it off).
- **Volume with the mouse wheel:** hover the volume slider and scroll up or down.
- **Resize the columns:** drag the thin wall between the left and right sides (double-click it to reset). Each device remembers its own split.
- **Like / Dislike (host):** with your YouTube Music account connected, the heart likes the current song on your account and the thumbs-down dislikes it (that also tunes your recommendations). A disliked song is skipped right away, and autoplay never plays it again this party.
- **Autoplay style (host):** in the controls, **Autoplay** picks what plays when nobody requests a song: **Familiar** (songs you know), **Discover** (new to you), **Deep cuts** (B-sides of artists you love), **Party** or **Chill**. The first three need your YouTube Music account; Party and Chill work without it. Changing it replaces the autoplay songs nobody voted for. Autoplay also spreads its picks across artists and remembers the last 150 songs, so it repeats itself much less.
- **Host audio (host):** turn it on when the music should play only on your PC (for example, you're streaming it on Discord). Your guests' pages stop playing anything and become a remote: they see what's on, a "Playing on the host's speakers" badge, and can still search, add and vote. Turn it off and everyone listens along again.
- **Who joined:** the host page shows a short note when someone new joins the party (only you see it).
- Song titles and artists link to YouTube Music (official videos to YouTube), and hovering a tag (Song, Autoplay, Playlist…) explains it.
- **Queue order:** most votes first. On a tie, requests and imports come before autoplay picks, then whoever has had fewer songs played, then the oldest. Autoplay picks look dimmed until someone votes for one, and an upvoted pick can pass unvoted requests. Songs the host drags stay pinned to their slot.
- **Remove your own song:** your songs (marked "You") have a **Remove** button until someone else votes for them.
- **Vote a song off:** every other song has a **Remove** vote. When 66% of the people in the party vote to remove it (not counting whoever added it, and never fewer than 3 votes), it leaves the queue and can't be added again for 30 minutes. Voting to remove takes back your upvote. Host picks and pinned songs can't be voted off.
- **Moderators:** in the people list, click **Make moderator** next to a friend. They get moderator controls under Now Playing to skip, pause, restart, lock and set songs per person, plus reorder, remove and ban from the queue. They can't end the party, clear the queue, change the video setting, import playlists or promote others.
- **Playlist import:** in the controls, paste a playlist link, **or a song link** (`music.youtube.com/watch?v=…`) to import that song's mix (up to 50 songs). A playlist adds up to 200 tracks. Imported songs start with **0 votes**, so friends' requests stay ahead until someone (you too) votes an import up. Auto-generated playlists (`RDCLAK…`) only import with your account connected (see below).
- **Copy public link** puts the friends' link on your clipboard. **Accept music videos** decides whether official music videos (not just songs) can be queued.
- Friends without YouTube Premium may see ads on their own device. Only their player is affected; the party keeps going. Phones stop playing when the screen locks or the guest switches apps.

## Windows app (no WSL or Docker)

`./scripts/build-exe.sh` (run in WSL) builds a standalone Windows app: a `Synthicate` folder with **`Synthicate.exe`**. Double-click it and the whole party runs on Windows: database, search, the app, the public link and the Discord status. Nothing else needs to be installed or running.

```bash
./scripts/build-exe.sh --out 'C:\Apps'   # builds C:\Apps\Synthicate (the folder is remembered in build.local.env)
./scripts/build-exe.sh                   # rebuild into the same folder
./scripts/build-exe.sh --with-login      # also copy your YouTube Music login (search-service/.auth) into the app
```

- **The build needs:** WSL, Windows Python 3.12+ (the `py` launcher), Go, Node.js. The first build downloads MongoDB for Windows (about 800 MB) and cloudflared, both pinned and checksum-verified. They are cached in `%LOCALAPPDATA%\Synthicate-build`. The app folder is about 300 MB. A self-check runs at the end on spare ports.
- **Rebuilding keeps your data:** your settings (`synthicate.env`, created from `party.local.env` the first time), parties (`data\`) and login (`auth\`) stay.
- **Using it:**
  - **Start:** double-click `Synthicate.exe`. **Stop:** Ctrl-C or close its window.
  - **YouTube Music login:** `Synthicate.exe connect` (same Incognito steps as above), `Synthicate.exe disconnect`.
  - **Public link:** it stays the same between parties. `Synthicate.exe --stop-tunnel` closes it, `--new-tunnel` opens a new one.
  - **Logs:** in `logs\`.
- **Don't run it while the WSL party (`./scripts/party.sh`) is running:** they use the same ports, and the app says so.
- **Windows SmartScreen / Defender:** the first start of a newly built app can be slow while Windows scans the new files. If SmartScreen shows "Windows protected your PC", click **More info → Run anyway** (the app isn't code-signed).

## Development

See [CLAUDE.md](CLAUDE.md) for the architecture, the WebSocket contract, and every command:

```bash
./scripts/dev.sh   # dev stack with hot reload (Vite on :5173)
./scripts/e2e.sh   # automated browser tests (host, guest, layout, extras) on the production build
```

CI (GitHub Actions) runs the Go, Python and frontend test suites on every push, checks that the Windows app builds, and scans the dependencies for known vulnerabilities (govulncheck, pip-audit, npm audit). The browser e2e suite can be started manually from the Actions tab.

## License

MIT, see [LICENSE](LICENSE).

## Stopping, crashes and WSL
- **Ctrl-C** (or closing the terminal) stops the party in a couple of seconds and keeps the public link for next time.
- If a party was **force-stopped** (terminal killed, PC slept…), just run `./scripts/party.sh` again: it cleans up what was left running (its old backend and containers) before starting. It only stops if *another* app uses one of its ports, and then tells you which.
- It works on **Windows (WSL2)** and on plain **Linux/macOS**. On WSL it checks that Windows can reach the party. WSL's `localhost` forwarding sometimes stops working (after sleep or a long uptime); then the script serves the Host page on WSL's own address (shown in the terminal) and tells you that `wsl --shutdown` in PowerShell brings `localhost` back. `PARTY_WSL_IP=1 ./scripts/party.sh` forces that mode.

## Autoplay from your own YouTube Music account
By default autoplay plays YouTube Music's radio for the current song, so one guest's request steers the music. Connect your account once and autoplay follows **your** taste instead (your "Mixed for you" mixes and your liked songs):

```bash
./scripts/connect-ytmusic.sh          # follow the on-screen steps (about 3 minutes; uses an Incognito window)
./scripts/party.sh                    # restart the party: "YouTube Music account connected"
./scripts/connect-ytmusic.sh --remove # disconnect
```

The script saves your browser's YouTube Music request headers to `search-service/.auth/browser.json`. They work like a login cookie, so the file is gitignored and only read on your PC. **Paste them only into that terminal, never into a chat.** Copy the login from an **Incognito window and close it afterwards** (the script explains how): a normal Chrome window replaces its login cookies within minutes, which breaks the copied login. If it still expires, `./scripts/party.sh` and the host page tell you; run the script again. Autoplay only plays music your account knows (likes, history, familiar artists from your mixes), prefers songs over music videos, and keeps using your last known music if the login stops working.

**Your history keeps learning:** with your account connected, every autoplay song and every song **you** add (host picks and imports) goes into your YouTube Music watch history once it has played for 30 seconds (or half of a short song), just like listening in YouTube Music. Quick skips don't count, and your guests' requests are never added, so they can't steer your recommendations.

## Discord status
While a party runs, your Discord profile can show **"Listening to Synthicate"** with the song, its artist and cover, the elapsed/remaining time bar, and a **Join the party** button for your friends (Discord shows the button to others, not on your own profile). When the music is paused it says "Paused"; between songs, "Waiting for the next song".

One-time setup (about 2 minutes):
1. Go to **https://discord.com/developers/applications** and sign in with your Discord account.
2. Click **New Application**, name it **Synthicate** (that's the name people see), accept the terms, click **Create**.
3. Optional: on **General Information**, set the **App Icon** to `frontend/public/presence-logo.png`, then **Save Changes**.
4. Copy the **Application ID** (General Information page, "Copy" button). It's a public number, not a secret.
5. Add this line to `party.local.env` (in the project folder; create the file from `party.env.example` if it doesn't exist):
   ```bash
   DISCORD_CLIENT_ID=paste-the-application-id-here
   ```
6. Make sure the **Discord desktop app** is open on this PC (the browser version can't show a status), then start the party: `./scripts/party.sh`. It says **"Discord status: on"**.

It works when the party runs in **WSL** (Discord on Windows), and on plain **Windows** (Git Bash), **Linux** and **macOS**: `party.sh` detects which one and starts the right helper. The status disappears when the party stops. If it doesn't show up, look at `.party/presence.log`.

## Secret co-host name
Put a secret nickname in `party.local.env` (gitignored; copy `party.env.example`):

```bash
COHOST_NICKNAME=your-secret-name
```

Anyone who joins with that nickname gets **full host controls** on their own device: skip, pause, restart, lock, clear queue, music videos, import, promote moderators and end the party. Others see them as **Host** (Co-host badge), never the secret name. Anyone who learns the name gets control, so keep it private and **use 10 or more characters**: it works like a password (`party.sh` and the Windows app warn when it's shorter). Guessing is slowed down: each person can only connect about once every 3 seconds through the public link.

## Security

- **Only this PC runs the party:**
  - Starting a party and getting the host controls only work from this PC, never through the public link.
  - The app only answers to its own addresses (`localhost`, the public link), and refuses requests other websites make in your browser. A malicious page you have open can't take over the host.
- **Guests:**
  - Each person (network address) can open about 10 connections at once, then one every 3 seconds, so nobody can flood the room with fake guests or guess the co-host name quickly.
  - Nicknames can't contain invisible or direction-changing characters, and only the real host and co-host can appear as "Host".
- **The pages:**
  - They carry a strict Content-Security-Policy (only the app's own code plus the YouTube player).
  - Song links and art come from YouTube Music, never from other guests.
- **Secrets stay local:** `party.local.env`, `search-service/.auth/` and the Windows app's `auth\` (readable only by your Windows user) never leave this PC. Never paste a login into a chat.
- **CI checks:** every change is scanned for known vulnerabilities in the Go, Python and app dependencies.

## Upgrading from DemocraJam
The project is now called **Synthicate**. After updating, the old Docker pieces aren't used anymore and can be removed:

```bash
docker volume rm democrajam-mongo     # old saved rooms (rooms are short-lived anyway)
docker rmi democrajam-search          # old search-service image
```

If you renamed the GitHub repository to `Synthicate`: `git remote set-url origin https://github.com/Erickln/Synthicate.git`

