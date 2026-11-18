package launcher

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"sync"
	"time"
)

// Child is a helper program (database, search service) that lives exactly as long as the party:
// it is placed in the party's Job (Windows), so it is killed even if Synthicate.exe crashes.
type Child struct {
	Name string
	cmd  *exec.Cmd
	done chan struct{}
	mu   sync.Mutex
	err  error
	log  io.Closer
}

// StartChild starts bin with args and env (added to ours), output appended to logPath.
func StartChild(job *Job, name, bin string, args, env []string, logPath string) (*Child, error) {
	logf, err := os.OpenFile(logPath, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		return nil, err
	}
	cmd := exec.Command(bin, args...)
	cmd.Env = append(os.Environ(), env...)
	cmd.Stdout, cmd.Stderr = logf, logf
	cmd.SysProcAttr = childAttr()
	if err := cmd.Start(); err != nil {
		_ = logf.Close()
		return nil, fmt.Errorf("start %s: %w", name, err)
	}
	if err := job.Add(cmd.Process); err != nil {
		_ = cmd.Process.Kill()
		_ = logf.Close()
		return nil, fmt.Errorf("%s: %w", name, err)
	}
	c := &Child{Name: name, cmd: cmd, done: make(chan struct{}), log: logf}
	go func() {
		err := cmd.Wait()
		c.mu.Lock()
		c.err = err
		c.mu.Unlock()
		_ = logf.Close()
		close(c.done)
	}()
	return c, nil
}

// Done is closed when the program exits.
func (c *Child) Done() <-chan struct{} { return c.done }

// Exited reports whether (and how) the program ended.
func (c *Child) Exited() (bool, error) {
	select {
	case <-c.done:
		c.mu.Lock()
		defer c.mu.Unlock()
		return true, c.err
	default:
		return false, nil
	}
}

// Stop asks politely (graceful, if given), waits up to grace, then kills.
func (c *Child) Stop(graceful func() error, grace time.Duration) {
	if done, _ := c.Exited(); done {
		return
	}
	if graceful != nil {
		_ = graceful()
		select {
		case <-c.done:
			return
		case <-time.After(grace):
		}
	}
	_ = c.cmd.Process.Kill()
	select {
	case <-c.done:
	case <-time.After(5 * time.Second):
	}
}

// ErrExited: a helper stopped while we were waiting for it.
var ErrExited = errors.New("stopped unexpectedly")

// WaitReady polls ready() until it succeeds, the child exits, or the timeout passes.
func (c *Child) WaitReady(ctx context.Context, timeout time.Duration, ready func(context.Context) bool) error {
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	tick := time.NewTicker(300 * time.Millisecond)
	defer tick.Stop()
	for {
		if ready(ctx) {
			return nil
		}
		select {
		case <-c.done:
			return fmt.Errorf("%s %w", c.Name, ErrExited)
		case <-ctx.Done():
			return fmt.Errorf("%s didn't start within %s", c.Name, timeout)
		case <-tick.C:
		}
	}
}

// HTTPOK is a ready check: GET url answers 200.
func HTTPOK(url string) func(context.Context) bool {
	client := &http.Client{Timeout: 3 * time.Second}
	return func(ctx context.Context) bool {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
		if err != nil {
			return false
		}
		resp, err := client.Do(req)
		if err != nil {
			return false
		}
		_ = resp.Body.Close()
		return resp.StatusCode == http.StatusOK
	}
}
