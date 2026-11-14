# Phase 0: playback spike (throwaway)

This is a single static page that tests the YouTube iFrame Player API the way the Host view will use it. It is **not part of the app**: delete it once the findings are recorded in `CLAUDE.md`.

## Run
```bash
cd spike
python3 -m http.server 8000 --bind 0.0.0.0
```
Open <http://localhost:8000/playback.html> in the browser where you are **signed in to YouTube Premium**. It must be served over http. `file://` breaks the API's origin check, which shows up as error 153.

**TV browser / another device:** WSL2 doesn't expose ports to the LAN by default. Use one of these:
- Enable mirrored networking (`networkingMode=mirrored` in `%UserProfile%\.wslconfig`, then `wsl --shutdown`), then open `http://<pc-lan-ip>:8000/playback.html`. You may also need to allow port 8000 in Windows Firewall.
- Or copy the `spike/` folder to the Proxmox box (or the Windows side) and run the same command there.

Some TV browsers block autoplay or don't support the iFrame API at all. That is part of what we're testing.

The log panel prefixes every line with the time and `visible`/`hidden`. Use **Copy log** to paste the results back.

## Tests

### Q1: Is playback ad-free with Premium?
1. Confirm you're signed in at youtube.com in the same browser (Premium badge on the logo).
2. Open the page and click **Start party**. Use **Next** several times, and also paste some popular YouTube Music IDs into the playlist. Ads are most likely on popular official tracks.
3. Watch for pre-rolls. In the log, an ad looks like an extra PLAYING/BUFFERING phase, or a different title, before the track starts.
4. For comparison, repeat once in a private window (not signed in). You should see ads there; this proves the test can detect them.

### Q2: Is a click required before playback starts?
1. Open `playback.html?auto=1` and **don't touch the page**. After 5 s the log prints `AUTOPLAY RESULT …`. Also check whether `onAutoplayBlocked` fired.
2. Repeat with `playback.html?auto=muted`. Browsers usually allow muted autoplay.
3. Reload a few times. Chrome's Media Engagement Index can allow unmuted autoplay on sites you visit often, so a result can change from one load to the next.
4. Without `?auto`: confirm **Start party** starts playback with sound.

### Q3: Does it keep advancing in a background tab or on a TV?
1. Click **Start party**, then **Jump to end −10 s**.
2. Switch to another tab right away (or minimise the window) for about 30 s. Do the same on another track if you like.
3. Come back and read the log: an `ENDED -> advancing` line and a `loadVideoById` line, both marked `[hidden]`, mean it advanced in the background. A `heartbeat gap` much larger than 5 s shows timer throttling (fine as long as the advance still happened).
4. Repeat on the TV browser if possible, including with the screen saver or display off.

### Q4: What does `onError` return for a non-embeddable video?
1. Click **Load invalid ID**: this should give error 2 or 100 and auto-skip.
2. Paste a known non-embeddable ID into **Load single ID**. Some official label or VEVO music videos block embedding; on youtube.com the "Share → Embed" option is missing or shows "Video unavailable" when embedded. Expect 101 or 150.
3. Also put a non-embeddable ID *in the playlist* to confirm the auto-skip moves on to the next track.

## Results
User confirmed on 2026-11-13 that all checks behaved as expected (ad-free with Premium). Detailed per-row results were not captured; see "Phase 0 findings" in `CLAUDE.md`.

### Template (for future re-runs)
| # | Question | Browser / device | Result | Notes |
|---|---|---|---|---|
| 1 | Ad-free with Premium? | | | |
| 2a | Unmuted autoplay without click? | | | |
| 2b | Muted autoplay without click? | | | |
| 3a | Advances in background tab? | | | |
| 3b | Advances on TV browser? | | | |
| 4 | `onError` code for non-embeddable | | | |
