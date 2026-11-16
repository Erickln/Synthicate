package presence

import (
	"context"
	"strconv"
	"time"
)

// Run keeps the Discord status in sync with the snapshots it receives until ctx ends (then it
// clears the status). It connects when Discord is running and reconnects when Discord restarts.
func Run(ctx context.Context, c *Client, updates <-chan Snapshot, logf func(string, ...any)) {
	var (
		last      Snapshot
		have      bool
		shownKey  string
		retry     = time.NewTicker(15 * time.Second)
		announced bool
	)
	defer retry.Stop()
	defer func() {
		if c.Connected() {
			_ = c.SetActivity(nil)
			c.Close()
		}
	}()
	apply := func() {
		if !have {
			return
		}
		if !c.Connected() {
			if err := c.Connect(); err != nil {
				if !announced {
					logf("discord: %v (retrying every 15 s)", err)
					announced = true
				}
				return
			}
			logf("discord: connected")
			announced, shownKey = false, ""
		}
		a := ActivityFor(last, time.Now())
		key := activityKey(a)
		if shownKey != "" && key == shownKey {
			return
		}
		if err := c.SetActivity(a); err != nil {
			logf("discord: %v", err)
			return
		}
		shownKey = key
	}
	for {
		select {
		case <-ctx.Done():
			return
		case s, ok := <-updates:
			if !ok {
				return
			}
			last, have = s, true
			apply()
		case <-retry.C:
			apply()
		}
	}
}

// activityKey identifies what's shown, ignoring tiny timeline drift (a seek or a pause changes it).
func activityKey(a *Activity) string {
	if a == nil {
		return "clear"
	}
	k := a.Details + "|" + a.State
	if a.Assets != nil {
		k += "|" + a.Assets.LargeImage + "|" + a.Assets.SmallImage
	}
	for _, b := range a.Buttons {
		k += "|" + b.URL
	}
	if a.Timestamps != nil {
		k += "|" + strconv.FormatInt(a.Timestamps.Start/3000, 10) // 3 s buckets: drift doesn't resend, seeks do
	}
	return k
}
