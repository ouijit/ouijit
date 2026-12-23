package core

import (
	"sync"
	"time"
)

// What the chats slice tells drain: which chats have a turn running (or wait
// on an approval in one), and holding or releasing their queued messages.
// While ouid drains, no queued message starts a turn: the next ouid sends it.
var (
	BusyChats  = func() []string { return nil }
	HoldQueues = func(hold bool) {}
)

const drainPoll = 100 * time.Millisecond

var (
	drainMu  sync.Mutex
	draining bool
	waiting  chan bool
)

// Draining is whether ouid waits for chat turns to end before it goes.
func Draining() bool {
	drainMu.Lock()
	defer drainMu.Unlock()
	return draining
}

// Drain returns true at the first moment no chat has a turn running, or false
// if CancelDrain comes first. Callers at once share one wait.
func Drain() bool { return beginDrain()() }

// beginDrain holds queued messages before it returns; the wait is what it returns.
func beginDrain() func() bool {
	drainMu.Lock()
	if waiting == nil {
		waiting = make(chan bool, 1)
		draining = true
		HoldQueues(true)
		log.Info("draining", "busy", BusyChats())
		go watchDrain(waiting)
	}
	done := waiting
	drainMu.Unlock()
	return func() bool {
		result := <-done
		done <- result
		return result
	}
}

func watchDrain(done chan bool) {
	for {
		drainMu.Lock()
		if waiting != done {
			drainMu.Unlock()
			return
		}
		if len(BusyChats()) == 0 {
			waiting = nil
			drainMu.Unlock()
			log.Info("drained")
			done <- true
			return
		}
		drainMu.Unlock()
		time.Sleep(drainPoll)
	}
}

// CancelDrain stops waiting to go: ouid carries on as it is. False if it was not waiting.
func CancelDrain() bool {
	drainMu.Lock()
	done := waiting
	if done == nil {
		drainMu.Unlock()
		return false
	}
	waiting = nil
	draining = false
	drainMu.Unlock()
	HoldQueues(false)
	log.Info("drain cancelled")
	done <- false
	return true
}
