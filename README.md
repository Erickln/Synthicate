# DemocraJam

DemocraJam is a collaborative music jukebox where democracy meets music. Create a room, invite your friends, and let everyone search, vote, and influence what plays next. The crowd decides the beat, one vote at a time.

The host plays music from YouTube in their browser (ideal with YouTube Premium: no ads) and can stream that tab to Discord. Friends scan a QR code, search YouTube Music, add songs and vote from their phone or computer. The queue reorders live by votes.

## Run a party

**You need:** Docker (running), Go 1.26+, Node.js 20.19+, and [`cloudflared`](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/). No Cloudflare account is needed.

```bash
./scripts/party.sh
```

This builds the app, starts everything, opens a temporary public link through a Cloudflare quick tunnel, and opens the Host page in your browser:

```
  🎉 DemocraJam party is running

  Host (open on this PC, signed in to YouTube Premium):  http://localhost:8090
  Friends join at:  https://<random-words>.trycloudflare.com
```

1. On the Host page, click **Start a party**, then **Start party** (this allows sound).
2. Share that browser tab on Discord (Go Live). Friends scan the QR code on screen, or open the "Friends join at" link.
3. Press **Ctrl-C** in the terminal to stop everything.

Notes:
- The public link is **new every time**. The QR code on the Host screen always shows the current one.
- Rooms are saved between runs (Docker volume `democrajam-mongo`). `./scripts/party.sh --reset-data` wipes them.
- `--no-tunnel` runs local-only. `--no-open` doesn't open the browser. Ports can be changed with `PARTY_PORT`, `PARTY_MONGO_PORT` and `PARTY_SEARCH_PORT`.
- While the party runs, anyone with the link can join. Stop the script when the party is over.
- Host shortcuts: `S` skip · `P` pause · `L` lock queue · `H` hide controls for a clean stream.

## Development

See [CLAUDE.md](CLAUDE.md) for the architecture, the WebSocket contract, and every command:

```bash
./scripts/dev.sh   # dev stack with hot reload (Vite on :5173)
./scripts/e2e.sh   # automated browser tests (Host + Guest)
```

CI (GitHub Actions) runs the Go, Python and frontend test suites on every push. The browser e2e suite can be started manually from the Actions tab.

## License

MIT, see [LICENSE](LICENSE).
