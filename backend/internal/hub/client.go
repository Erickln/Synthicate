package hub

import (
	"context"
	"encoding/json"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/gorilla/websocket"
	"golang.org/x/time/rate"
)

// Connection tuning. Package-level so tests can shorten them.
var (
	writeWait      = 10 * time.Second
	pongWait       = 60 * time.Second
	pingPeriod     = 54 * time.Second // must be < pongWait; server-driven, so no browser timers needed
	joinTimeout    = 10 * time.Second
	maxMessageSize = int64(4096)
	sendBuffer     = 64
	msgRate        = rate.Limit(10)
	msgBurst       = 20
	maxNickname    = 24
)

// Names only the real host and co-host may appear with; a guest choosing one shows as "Guest".
var reservedNicknames = map[string]bool{"host": true, "co-host": true, "cohost": true, "co host": true}

func reservedNickname(name string) bool { return reservedNicknames[strings.ToLower(name)] }

var guestIDRe = regexp.MustCompile(`^[A-Za-z0-9-]{8,64}$`)

// Client is one WebSocket connection.
//
// Ownership of `send`: before the room actor accepts the join, the connection's read goroutine
// owns it; afterwards only the actor sends on or closes it. closeCode/closeText are written by
// the owner right before close(send), which the write pump observes.
type Client struct {
	conn    *websocket.Conn
	send    chan []byte
	limiter *rate.Limiter

	// Identity: set before the join is submitted (guestID, nickname) or by the actor while
	// accepting it (isHost, publicID). Read-only afterwards.
	guestID  string
	nickname string
	cohost   bool // joined with the co-host nickname (set by the actor at join)
	publicID string
	isHost   bool

	closeCode int
	closeText string
}

func newClient(conn *websocket.Conn) *Client {
	return &Client{
		conn:    conn,
		send:    make(chan []byte, sendBuffer),
		limiter: rate.NewLimiter(msgRate, msgBurst),
	}
}

// trySend queues a message without blocking. It returns false if the buffer is full.
func (c *Client) trySend(msg []byte) bool {
	select {
	case c.send <- msg:
		return true
	default:
		return false
	}
}

// shutdown makes the write pump flush queued messages, send a close frame, and close the socket.
// Only the current owner of `send` may call it, exactly once.
func (c *Client) shutdown(code int, text string) {
	c.closeCode, c.closeText = code, text
	close(c.send)
}

func (c *Client) writePump() {
	ticker := time.NewTicker(pingPeriod)
	defer func() {
		ticker.Stop()
		_ = c.conn.Close()
	}()
	for {
		select {
		case msg, ok := <-c.send:
			_ = c.conn.SetWriteDeadline(time.Now().Add(writeWait))
			if !ok {
				code := c.closeCode
				if code == 0 {
					code = websocket.CloseNormalClosure
				}
				_ = c.conn.WriteMessage(websocket.CloseMessage, websocket.FormatCloseMessage(code, c.closeText))
				return
			}
			if err := c.conn.WriteMessage(websocket.TextMessage, msg); err != nil {
				return
			}
		case <-ticker.C:
			_ = c.conn.SetWriteDeadline(time.Now().Add(writeWait))
			if err := c.conn.WriteMessage(websocket.PingMessage, nil); err != nil {
				return
			}
		}
	}
}

// serveConn runs the connection: join handshake, then forwards every message to the room actor.
func (h *Hub) serveConn(conn *websocket.Conn, code string) {
	c := newClient(conn)
	go c.writePump()
	conn.SetReadLimit(maxMessageSize)

	// 1. Handshake: the first message must be join_room, within joinTimeout.
	_ = conn.SetReadDeadline(time.Now().Add(joinTimeout))
	reject := func(errCode, msg, reqID string, closeCode int) {
		c.trySend(errorMsg(errCode, msg, reqID))
		c.shutdown(closeCode, errCode)
		drain(conn)
	}
	_, data, err := conn.ReadMessage()
	if err != nil {
		reject(CodeNotJoined, "expected join_room", "", CloseProtocolError)
		return
	}
	var env Envelope
	if json.Unmarshal(data, &env) != nil || env.Type != TypeJoinRoom {
		reject(CodeNotJoined, "the first message must be join_room", env.RequestID, CloseProtocolError)
		return
	}
	var jp JoinPayload
	if json.Unmarshal(env.Payload, &jp) != nil || !guestIDRe.MatchString(jp.GuestID) {
		reject(CodeInvalidMessage, "join_room needs a guestId (8-64 chars: letters, digits, '-')", env.RequestID, CloseProtocolError)
		return
	}
	c.guestID = jp.GuestID
	c.nickname = sanitizeNickname(jp.Nickname)

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	rh, jerr := h.join(ctx, code, c, jp.HostToken, env.RequestID)
	cancel()
	if jerr != nil {
		reject(jerr.code, jerr.message, env.RequestID, jerr.closeCode)
		return
	}

	// 2. Joined: the actor now owns c.send. Keep reading until the socket dies.
	_ = conn.SetReadDeadline(time.Now().Add(pongWait))
	conn.SetPongHandler(func(string) error { return conn.SetReadDeadline(time.Now().Add(pongWait)) })
	for {
		_, data, err := conn.ReadMessage()
		if err != nil {
			break
		}
		if !c.limiter.Allow() {
			rh.post(cmdNotify{c: c, msg: errorMsg(CodeRateLimited, "too many messages, slow down", "")})
			continue
		}
		var env Envelope
		if err := json.Unmarshal(data, &env); err != nil || env.Type == "" {
			rh.post(cmdNotify{c: c, msg: errorMsg(CodeInvalidMessage, "messages must be JSON {type, payload}", "")})
			continue
		}
		rh.post(cmdMessage{c: c, env: env})
	}
	rh.post(cmdLeave{c: c})
}

// drain reads until the peer closes or the write pump closes the socket, so the close frame
// queued by shutdown is delivered instead of the connection being torn down first.
func drain(conn *websocket.Conn) {
	_ = conn.SetReadDeadline(time.Now().Add(writeWait))
	for {
		if _, _, err := conn.ReadMessage(); err != nil {
			return
		}
	}
}

// sanitizeNickname drops control and invisible formatting characters (zero-width spaces, text
// direction overrides that could make a name look like someone else's), collapses spaces and
// limits the length.
func sanitizeNickname(s string) string {
	s = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) || unicode.Is(unicode.Cf, r) {
			return -1
		}
		return r
	}, s)
	s = strings.Join(strings.Fields(s), " ")
	if utf8.RuneCountInString(s) > maxNickname {
		s = string([]rune(s)[:maxNickname])
	}
	return s
}
