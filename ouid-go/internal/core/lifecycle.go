// Package core starts and stops ouid, and holds what every slice shares
// about its lifecycle: when terminals are back, when recovery is done, and
// what has to happen as it stops.
package core

import (
	"sort"
	"sync"
)

// Stage is a point in starting up that calls can wait for.
type Stage struct {
	once sync.Once
	done chan struct{}
}

func newStage() *Stage { return &Stage{done: make(chan struct{})} }

func (s *Stage) Reach()                { s.once.Do(func() { close(s.done) }) }
func (s *Stage) Wait()                 { <-s.done }
func (s *Stage) Done() <-chan struct{} { return s.done }

var (
	// EnvLoaded is reached once the user's login-shell environment is in os.Environ.
	EnvLoaded = newStage()
	// TerminalsBack is reached once terminals from before are reattached.
	TerminalsBack = newStage()
	// Recovered is reached once chats and everything else from before have resumed.
	Recovered = newStage()
)

// How ouid is stopping.
type How string

const (
	// Stop leaves terminals running in their holders for the next ouid.
	Stop How = "stop"
	// Shutdown ends every terminal too.
	Shutdown How = "shutdown"
	// Restart exits with RestartExit so whoever runs ouid starts it again.
	Restart How = "restart"
)

type stopHook struct {
	order int
	fn    func(How)
}

var (
	hooksMu  sync.Mutex
	hooks    []stopHook
	recovers []func()
	resumes  []func()
)

// AtStop runs fn as ouid stops, lowest order first. Terminals detach at 50,
// chats end at 60, the database closes at 100.
func AtStop(order int, fn func(How)) {
	hooksMu.Lock()
	hooks = append(hooks, stopHook{order, fn})
	hooksMu.Unlock()
}

func runStopHooks(how How) {
	hooksMu.Lock()
	list := append([]stopHook{}, hooks...)
	hooksMu.Unlock()
	sort.SliceStable(list, func(i, j int) bool { return list[i].order < list[j].order })
	for _, h := range list {
		func() {
			defer func() { _ = recover() }()
			h.fn(how)
		}()
	}
}

// AtRecover runs fn as ouid starts, once the database is open, alongside the
// others; TerminalsBack is reached once every one has returned.
func AtRecover(fn func()) {
	hooksMu.Lock()
	recovers = append(recovers, fn)
	hooksMu.Unlock()
}

// AfterTerminals runs fn once terminals are back and the user's environment
// is read, as chats resume; Recovered is reached once every one has returned.
func AfterTerminals(fn func()) {
	hooksMu.Lock()
	resumes = append(resumes, fn)
	hooksMu.Unlock()
}

// Version is this build's, as the hello says it.
var Version = "dev"

// E2E is whether ouid runs under the test suite (OUIJIT_E2E=1).
var E2E bool
