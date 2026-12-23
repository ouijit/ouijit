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
