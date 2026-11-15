// Command wsclient is a dev/test client for the DemocraJam WebSocket protocol.
//
//	go run ./cmd/wsclient -nick ann                           # guest (joins the active party)
//	go run ./cmd/wsclient -room ABCD -nick ann                # guest of a specific room
//	go run ./cmd/wsclient -room ABCD -host <hostToken>        # host
//
// It joins the room, prints every server message as a one-line summary (or raw JSON with -raw),
// and sends commands typed on stdin, one per line:
//
//	find <query>        search via the REST API and add the first result
//	add <videoId> <seconds> <title...>
//	vote <n>            toggle vote on queue item n (1-based, as printed)
//	remove <n>          (host) remove queue item n
//	pop | skip          (host) end/skip the current song
//	error [code]        (host) report the current song as unplayable (default 150)
//	pause | resume | lock | unlock | close
//	ban <publicId>      (host)
//	move <n> <to>       (host) pin queue item n at position <to> (1-based)
//	unpin <n>           (host) return item n to vote order
//	limit <n>           (host/mod) songs per person: 0 (unlimited), 1, 2, 3, 5, 10
//	restart             (host/mod) restart the current song
//	clear               (host) clear the queue
//	mod <publicId> | unmod <publicId>   (host) grant/revoke moderator
//	videos on|off       (host) accept music videos
//	import <url>        (host) import a YouTube Music playlist
//	{...}               any raw JSON envelope
package main

import (
	"bufio"
	"encoding/json"
	"flag"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/gorilla/websocket"

	"github.com/Erickln/DemocraJam/backend/internal/hub"
	"github.com/Erickln/DemocraJam/backend/internal/room"
)

type state struct {
	mu    sync.Mutex
	queue []hub.QueueItemDTO
	now   *hub.QueueItemDTO
}

func main() {
	wsURL := flag.String("url", "ws://localhost:8080/ws", "WebSocket endpoint")
	code := flag.String("room", "", "room code (default: the active party, via /api/session)")
	hostToken := flag.String("host", "", "host token (join as host)")
	guestID := flag.String("guest", "", "guest ID (default: random)")
	nick := flag.String("nick", "", "nickname")
	name := flag.String("name", "", "label for output lines (default: nick or role)")
	raw := flag.Bool("raw", false, "print raw JSON instead of summaries")
	linger := flag.Duration("linger", 0, "after stdin ends, keep listening this long (0 = until closed)")
	flag.Parse()
	if *guestID == "" {
		*guestID = "cli-" + uuid.NewString()
	}
	label := *name
	if label == "" {
		label = *nick
	}
	if label == "" {
		label = map[bool]string{true: "host", false: "guest"}[*hostToken != ""]
	}

	u, err := url.Parse(*wsURL)
	if err != nil {
		fatal(err)
	}
	restBase := strings.Replace(strings.Replace(u.Scheme, "wss", "https", 1), "ws", "http", 1) + "://" + u.Host
	if *code == "" {
		if *code, err = activeSession(restBase); err != nil {
			fatal(err)
		}
	}
	q := u.Query()
	q.Set("room", *code)
	u.RawQuery = q.Encode()
	conn, resp, err := websocket.DefaultDialer.Dial(u.String(), nil)
	if err != nil {
		if resp != nil {
			fatal(fmt.Errorf("dial: %v (HTTP %d)", err, resp.StatusCode))
		}
		fatal(err)
	}
	defer conn.Close()

	var wmu sync.Mutex
	send := func(msgType string, payload any) {
		wmu.Lock()
		defer wmu.Unlock()
		if err := conn.WriteJSON(map[string]any{"type": msgType, "payload": payload, "requestId": strconv.FormatInt(time.Now().UnixMilli(), 36)}); err != nil {
			fmt.Fprintf(os.Stderr, "[%s] send failed: %v\n", label, err)
		}
	}
	send(hub.TypeJoinRoom, hub.JoinPayload{GuestID: *guestID, Nickname: *nick, HostToken: *hostToken})

	st := &state{}
	done := make(chan struct{})
	go func() {
		defer close(done)
		for {
			_, data, err := conn.ReadMessage()
			if err != nil {
				if ce, ok := err.(*websocket.CloseError); ok {
					fmt.Printf("[%s] closed %d %s\n", label, ce.Code, ce.Text)
				} else {
					fmt.Printf("[%s] disconnected: %v\n", label, err)
				}
				return
			}
			if *raw {
				fmt.Printf("[%s] %s\n", label, data)
			}
			printMsg(label, data, st, !*raw)
		}
	}()

	go func() {
		sc := bufio.NewScanner(os.Stdin)
		for sc.Scan() {
			line := strings.TrimSpace(sc.Text())
			if line == "" {
				continue
			}
			if err := runCommand(line, send, st, restBase); err != nil {
				fmt.Fprintf(os.Stderr, "[%s] %v\n", label, err)
			}
		}
		if *linger > 0 {
			time.Sleep(*linger)
			wmu.Lock()
			_ = conn.WriteMessage(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.CloseNormalClosure, "bye"))
			wmu.Unlock()
		}
	}()
	<-done
}

func runCommand(line string, send func(string, any), st *state, restBase string) error {
	if strings.HasPrefix(line, "{") {
		var env hub.Envelope
		if err := json.Unmarshal([]byte(line), &env); err != nil {
			return fmt.Errorf("invalid JSON: %v", err)
		}
		send(env.Type, env.Payload)
		return nil
	}
	cmd, rest, _ := strings.Cut(line, " ")
	rest = strings.TrimSpace(rest)
	switch cmd {
	case "find":
		songs, err := search(restBase, rest)
		if err != nil {
			return err
		}
		if len(songs) == 0 {
			return fmt.Errorf("no results for %q", rest)
		}
		send(hub.TypeAddSong, hub.AddSongPayload{Song: songs[0]})
	case "add":
		f := strings.SplitN(rest, " ", 3)
		if len(f) < 3 {
			return fmt.Errorf("usage: add <videoId> <seconds> <title>")
		}
		secs, _ := strconv.Atoi(f[1])
		send(hub.TypeAddSong, hub.AddSongPayload{Song: room.Song{VideoID: f[0], DurationSeconds: secs, Title: f[2], Artist: "wsclient"}})
	case "vote", "remove":
		id, err := st.itemAt(rest)
		if err != nil {
			return err
		}
		if cmd == "vote" {
			send(hub.TypeToggleVote, hub.ItemPayload{ItemID: id})
		} else {
			send(hub.TypeHostRemoveSong, hub.ItemPayload{ItemID: id})
		}
	case "pop", "skip":
		t := map[string]string{"pop": hub.TypeHostPopNext, "skip": hub.TypeHostSkip}[cmd]
		send(t, hub.CurrentItemPayload{CurrentItemID: st.nowID()})
	case "error":
		c, _ := strconv.Atoi(rest)
		if c == 0 {
			c = 150
		}
		send(hub.TypeSongError, hub.SongErrorPayload{ItemID: st.nowID(), ErrorCode: c})
	case "pause":
		send(hub.TypeHostPause, struct{}{})
	case "resume":
		send(hub.TypeHostResume, struct{}{})
	case "lock", "unlock":
		send(hub.TypeHostLockQueue, hub.LockPayload{Locked: cmd == "lock"})
	case "close":
		send(hub.TypeHostCloseRoom, struct{}{})
	case "ban":
		send(hub.TypeHostBanGuest, hub.BanPayload{PublicID: rest})
	case "restart":
		send(hub.TypeHostRestart, hub.CurrentItemPayload{CurrentItemID: st.nowID()})
	case "clear":
		send(hub.TypeHostClearQueue, struct{}{})
	case "mod", "unmod":
		send(hub.TypeHostSetMod, hub.SetModPayload{PublicID: rest, Moderator: cmd == "mod"})
	case "videos":
		send(hub.TypeHostVideos, hub.VideosPayload{Accept: rest != "off"})
	case "import":
		send(hub.TypeHostImport, hub.ImportPayload{URL: rest})
	case "move":
		f := strings.Fields(rest)
		if len(f) != 2 {
			return fmt.Errorf("usage: move <n> <to>")
		}
		id, err := st.itemAt(f[0])
		if err != nil {
			return err
		}
		to, err := strconv.Atoi(f[1])
		if err != nil || to < 1 {
			return fmt.Errorf("usage: move <n> <to> (positions start at 1)")
		}
		send(hub.TypeHostMoveSong, hub.MovePayload{ItemID: id, ToIndex: to - 1})
	case "unpin":
		id, err := st.itemAt(rest)
		if err != nil {
			return err
		}
		send(hub.TypeHostUnpinSong, hub.ItemPayload{ItemID: id})
	case "limit":
		n, err := strconv.Atoi(rest)
		if err != nil {
			return fmt.Errorf("usage: limit <0|1|2|3|5|10>")
		}
		send(hub.TypeHostSongLimit, hub.SongLimitPayload{Limit: n})
	default:
		return fmt.Errorf("unknown command %q", cmd)
	}
	return nil
}

func activeSession(base string) (string, error) {
	resp, err := http.Get(base + "/api/session")
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusNotFound {
		return "", fmt.Errorf("no party is running (start one at %s/host)", base)
	}
	var s struct {
		Code string `json:"code"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&s); err != nil || s.Code == "" {
		return "", fmt.Errorf("session: HTTP %d", resp.StatusCode)
	}
	return s.Code, nil
}

func search(base, q string) ([]room.Song, error) {
	resp, err := http.Get(base + "/api/search?q=" + url.QueryEscape(q))
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("search: HTTP %d", resp.StatusCode)
	}
	var songs []room.Song
	return songs, json.NewDecoder(resp.Body).Decode(&songs)
}

func (s *state) itemAt(arg string) (string, error) {
	n, err := strconv.Atoi(arg)
	s.mu.Lock()
	defer s.mu.Unlock()
	if err != nil || n < 1 || n > len(s.queue) {
		return "", fmt.Errorf("no queue item %q (queue has %d)", arg, len(s.queue))
	}
	return s.queue[n-1].ID, nil
}

func (s *state) nowID() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.now == nil {
		return ""
	}
	return s.now.ID
}

func printMsg(label string, data []byte, st *state, summarize bool) {
	var env hub.Envelope
	if json.Unmarshal(data, &env) != nil {
		fmt.Printf("[%s] ?? %s\n", label, data)
		return
	}
	out := func(format string, a ...any) {
		if summarize {
			fmt.Printf("[%s] "+format+"\n", append([]any{label}, a...)...)
		}
	}
	switch env.Type {
	case hub.TypeJoined:
		var p hub.JoinedPayload
		_ = json.Unmarshal(env.Payload, &p)
		out("joined %s as %s (publicId %s)", p.Code, p.Role, p.PublicID)
	case hub.TypeQueueUpdated:
		var p hub.QueueUpdatedPayload
		_ = json.Unmarshal(env.Payload, &p)
		st.mu.Lock()
		st.queue = p.Queue
		st.mu.Unlock()
		lock := ""
		if p.Locked {
			lock = " [LOCKED]"
		}
		if p.SongLimit > 0 {
			lock += fmt.Sprintf(" [limit %d/person]", p.SongLimit)
		}
		if !p.AcceptVideos {
			lock += " [no videos]"
		}
		if len(p.Queue) == 0 {
			out("queue: (empty)%s", lock)
			return
		}
		lines := make([]string, len(p.Queue))
		for i, it := range p.Queue {
			lines[i] = fmt.Sprintf("%d) %s", i+1, itemLine(it))
		}
		out("queue%s:\n      %s", lock, strings.Join(lines, "\n      "))
	case hub.TypeNowPlaying:
		var p hub.NowPlayingPayload
		_ = json.Unmarshal(env.Payload, &p)
		st.mu.Lock()
		st.now = p.Item
		st.mu.Unlock()
		if p.Item == nil {
			out("now playing: nothing")
			return
		}
		paused := ""
		if p.Paused {
			paused = " (paused)"
		}
		out("now playing: %s%s", itemLine(*p.Item), paused)
	case hub.TypeHostStatus:
		var p hub.HostStatusPayload
		_ = json.Unmarshal(env.Payload, &p)
		out("host connected: %v", p.Connected)
	case hub.TypeRoster:
		var p hub.RosterPayload
		_ = json.Unmarshal(env.Payload, &p)
		names := make([]string, len(p.Users))
		for i, u := range p.Users {
			names[i] = fmt.Sprintf("%s(%s,%s)", u.Nickname, u.Role, u.PublicID)
		}
		out("people: %s", strings.Join(names, " "))
	case hub.TypeRoleUpdated:
		var p hub.RolePayload
		_ = json.Unmarshal(env.Payload, &p)
		out("ROLE %s", p.Role)
	case hub.TypeImportDone:
		var p hub.ImportDonePayload
		_ = json.Unmarshal(env.Payload, &p)
		out("IMPORTED %q: added %d, skipped %d", p.Title, p.Added, p.Skipped)
	case hub.TypeRoomClosed:
		var p hub.RoomClosedPayload
		_ = json.Unmarshal(env.Payload, &p)
		out("ROOM CLOSED (%s)", p.Reason)
	case hub.TypeError:
		var p hub.ErrorPayload
		_ = json.Unmarshal(env.Payload, &p)
		out("ERROR %s: %s", p.Code, p.Message)
	default:
		out("%s %s", env.Type, env.Payload)
	}
}

func itemLine(it hub.QueueItemDTO) string {
	by := "autoplay"
	if it.AddedBy != nil {
		by = "by " + it.AddedBy.Nickname
		if by == "by " {
			by = "by " + it.AddedBy.PublicID
		}
	}
	var flags []string
	if it.AddedByMe {
		flags = append(flags, "mine")
	}
	if it.VotedByMe {
		flags = append(flags, "voted")
	}
	if it.Pinned {
		flags = append(flags, "pinned")
	}
	if it.ByHost {
		flags = append(flags, "host pick")
	}
	f := ""
	if len(flags) > 0 {
		f = " {" + strings.Join(flags, ",") + "}"
	}
	kind := ""
	if it.Song.Kind == room.KindVideo {
		kind = " (video)"
	}
	return fmt.Sprintf("%s%s - %s [%d votes] %s%s", it.Song.Title, kind, it.Song.Artist, it.Votes, by, f)
}

func fatal(err error) {
	fmt.Fprintln(os.Stderr, "wsclient:", err)
	os.Exit(1)
}
