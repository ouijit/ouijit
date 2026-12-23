// Package sessions is every live terminal and chat, whichever slice runs it:
// what `ouijit session list` shows and what a token's session id names.
package sessions

import (
	"sort"
	"sync"
)

type Session struct {
	PtyID        string         `json:"ptyId"`
	Surface      string         `json:"surface"` // "terminal" or "chat"
	Label        string         `json:"label"`
	ProjectPath  string         `json:"projectPath"`
	TaskID       *int           `json:"taskId,omitempty"`
	WorktreePath string         `json:"worktreePath,omitempty"`
	Sandbox      map[string]any `json:"sandbox,omitempty"`
	AgentStatus  *string        `json:"agentStatus"`
	Background   int            `json:"background,omitempty"`
	IsRunner     bool           `json:"isRunner,omitempty"`
	ParentPtyID  string         `json:"parentPtyId,omitempty"`
	Role         string         `json:"role,omitempty"` // a chat's: "card", "home"
	// Working and Awaiting are a chat's turn running, or waiting on the user, for the machine's counts.
	Working  bool `json:"-"`
	Awaiting bool `json:"-"`
}

// A Provider lists the sessions one slice runs.
type Provider func() []Session

var (
	mu        sync.RWMutex
	providers = map[string]Provider{}
)

// Provide registers the lister for a kind of session ("terminal", "chat").
func Provide(kind string, p Provider) {
	mu.Lock()
	providers[kind] = p
	mu.Unlock()
}

func List() []Session {
	mu.RLock()
	ps := make([]Provider, 0, len(providers))
	for _, p := range providers {
		ps = append(ps, p)
	}
	mu.RUnlock()
	var out []Session
	for _, p := range ps {
		out = append(out, p()...)
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].PtyID < out[j].PtyID })
	return out
}

func Get(id string) (Session, bool) {
	for _, s := range List() {
		if s.PtyID == id {
			return s, true
		}
	}
	return Session{}, false
}

func IsLive(id string) bool {
	_, ok := Get(id)
	return ok
}

var (
	endersMu sync.RWMutex
	enders   = map[string]func(id string){}
)

// ProvideEnd registers how a kind of session ends, waiting until it has.
func ProvideEnd(kind string, end func(id string)) {
	endersMu.Lock()
	enders[kind] = end
	endersMu.Unlock()
}

// End ends each session listed, every one at once, and returns once all have.
func End(list []Session) {
	var wg sync.WaitGroup
	for _, s := range list {
		endersMu.RLock()
		end := enders[s.Surface]
		endersMu.RUnlock()
		if end == nil {
			continue
		}
		wg.Add(1)
		go func() {
			defer wg.Done()
			end(s.PtyID)
		}()
	}
	wg.Wait()
}

// EndProject ends the sessions whose project matches, as removing a project does.
func EndProject(matches func(projectPath string) bool) {
	var list []Session
	for _, s := range List() {
		if matches(s.ProjectPath) {
			list = append(list, s)
		}
	}
	End(list)
}
