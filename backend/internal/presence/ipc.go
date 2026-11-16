package presence

import (
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"strconv"
	"sync/atomic"
	"time"
)

// Discord IPC opcodes (frames: little-endian uint32 op, uint32 length, JSON payload).
const (
	opHandshake = 0
	opFrame     = 1
	opClose     = 2
	opPing      = 3
	opPong      = 4
)

// ErrNoDiscord: no Discord desktop app is listening on this PC (not running, or not logged in).
var ErrNoDiscord = errors.New("discord is not running on this PC")

// Client is a connection to the local Discord app.
type Client struct {
	clientID string
	conn     io.ReadWriteCloser
	nonce    atomic.Int64
	// typeOK: Discord accepted activity.type (Listening). Older clients reject it: then it's omitted.
	typeOK bool
	// Dial opens the IPC pipe/socket (dial() for this OS; tests use a fake).
	Dial func() (io.ReadWriteCloser, error)
	// Timeout for each reply from Discord.
	Timeout time.Duration
}

func NewClient(clientID string) *Client {
	return &Client{clientID: clientID, typeOK: true, Dial: dial, Timeout: 10 * time.Second}
}

// Connected reports whether a handshake succeeded and the connection is open.
func (c *Client) Connected() bool { return c.conn != nil }

// Connect opens the pipe/socket and does the handshake (waits for READY).
func (c *Client) Connect() error {
	c.Close()
	conn, err := c.Dial()
	if err != nil {
		return err
	}
	c.conn = conn
	if err := c.write(opHandshake, map[string]any{"v": 1, "client_id": c.clientID}); err != nil {
		c.Close()
		return err
	}
	op, data, err := c.read()
	if err != nil {
		c.Close()
		return err
	}
	if op == opClose {
		c.Close()
		return fmt.Errorf("discord refused the connection: %s (check DISCORD_CLIENT_ID)", data)
	}
	var msg struct {
		Evt string `json:"evt"`
	}
	_ = json.Unmarshal(data, &msg)
	if msg.Evt != "READY" {
		c.Close()
		return fmt.Errorf("unexpected handshake reply: %s", data)
	}
	return nil
}

// SetActivity shows a (nil clears it). If Discord rejects activity.type, it's retried without it.
func (c *Client) SetActivity(a *Activity) error {
	if c.conn == nil {
		return ErrNoDiscord
	}
	err := c.setActivity(a)
	var de *DiscordError
	if errors.As(err, &de) && a != nil && a.Type != 0 && c.typeOK {
		c.typeOK = false // this Discord doesn't know "Listening": fall back to the default type
		return c.setActivity(a)
	}
	return err
}

// DiscordError is an error reply from Discord (bad activity, unknown field...).
type DiscordError struct{ Message string }

func (e *DiscordError) Error() string { return "discord: " + e.Message }

func (c *Client) setActivity(a *Activity) error {
	args := map[string]any{"pid": os.Getpid()}
	if a != nil {
		act := *a
		if !c.typeOK {
			act.Type = 0
		}
		args["activity"] = act
	}
	nonce := strconv.FormatInt(c.nonce.Add(1), 10)
	if err := c.write(opFrame, map[string]any{"cmd": "SET_ACTIVITY", "args": args, "nonce": nonce}); err != nil {
		c.Close()
		return err
	}
	for {
		op, data, err := c.read()
		if err != nil {
			c.Close()
			return err
		}
		switch op {
		case opPing:
			_ = c.writeRaw(opPong, data)
			continue
		case opClose:
			c.Close()
			return fmt.Errorf("discord closed the connection: %s", data)
		}
		var reply struct {
			Evt   string `json:"evt"`
			Nonce string `json:"nonce"`
			Data  struct {
				Message string `json:"message"`
			} `json:"data"`
		}
		if json.Unmarshal(data, &reply) != nil || reply.Nonce != nonce {
			continue // an event for something else
		}
		if reply.Evt == "ERROR" {
			return &DiscordError{Message: reply.Data.Message}
		}
		return nil
	}
}

func (c *Client) Close() {
	if c.conn != nil {
		_ = c.conn.Close()
		c.conn = nil
	}
}

func (c *Client) write(op uint32, payload any) error {
	data, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	return c.writeRaw(op, data)
}

func (c *Client) writeRaw(op uint32, data []byte) error {
	buf := make([]byte, 8+len(data))
	binary.LittleEndian.PutUint32(buf[0:4], op)
	binary.LittleEndian.PutUint32(buf[4:8], uint32(len(data)))
	copy(buf[8:], data)
	_, err := c.conn.Write(buf)
	return err
}

// read returns the next frame, failing after Timeout (Windows pipes have no deadlines).
func (c *Client) read() (uint32, []byte, error) {
	type frame struct {
		op   uint32
		data []byte
		err  error
	}
	conn := c.conn
	ch := make(chan frame, 1)
	go func() {
		var hdr [8]byte
		if _, err := io.ReadFull(conn, hdr[:]); err != nil {
			ch <- frame{err: err}
			return
		}
		n := binary.LittleEndian.Uint32(hdr[4:8])
		if n > 1<<20 {
			ch <- frame{err: errors.New("discord frame too large")}
			return
		}
		data := make([]byte, n)
		_, err := io.ReadFull(conn, data)
		ch <- frame{op: binary.LittleEndian.Uint32(hdr[0:4]), data: data, err: err}
	}()
	select {
	case f := <-ch:
		return f.op, f.data, f.err
	case <-time.After(c.Timeout):
		_ = conn.Close()
		return 0, nil, errors.New("discord did not answer in time")
	}
}
