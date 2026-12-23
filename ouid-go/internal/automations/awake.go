package automations

import (
	"sync"
	"time"
)

const (
	beatEvery = 5 * time.Second
	// A wall clock running this far ahead of the monotonic one between beats was sleep.
	sleptGap = 30 * time.Second
	// Awake this long since a sleep before work starts; a dark wake sleeps again well within it.
	settleFor = 90 * time.Second
)

// Go's monotonic clock stops while the machine sleeps, on macOS and Linux
// both, so time since `began` is time awake; the wall clock shows the sleeps.
var awake = struct {
	sync.Mutex
	began, last, awakeSince time.Time
	sleeps                  int
	wasSettled, justSettled bool
}{wasSettled: true}

func init() {
	now := time.Now()
	awake.began, awake.last, awake.awakeSince = now, now, now.Add(-settleFor)
}

func beat() {
	awake.Lock()
	defer awake.Unlock()
	now := time.Now()
	mono := now.Sub(awake.last)
	wall := now.Round(0).Sub(awake.last.Round(0))
	awake.last = now
	if wall-mono > sleptGap || wall < 0 {
		awake.sleeps++
		awake.awakeSince = now
	}
	settled := now.Sub(awake.awakeSince) >= settleFor
	if settled && !awake.wasSettled {
		awake.justSettled = true
	}
	awake.wasSettled = settled
}

func takeJustSettled() bool {
	awake.Lock()
	defer awake.Unlock()
	just := awake.justSettled
	awake.justSettled = false
	return just
}

func awakeNow() time.Duration {
	beat()
	awake.Lock()
	defer awake.Unlock()
	return time.Since(awake.began)
}

func sleepCount() int {
	beat()
	awake.Lock()
	defer awake.Unlock()
	return awake.sleeps
}

func settled() bool {
	beat()
	awake.Lock()
	defer awake.Unlock()
	return awake.wasSettled
}

func startAwakeClock(onBeat, onSettled func()) {
	go func() {
		for range time.Tick(beatEvery) {
			beat()
			onBeat()
			if takeJustSettled() {
				onSettled()
			}
		}
	}()
}
