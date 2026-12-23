package terminals

import (
	"sync"

	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
)

// What a terminal's agent last reported through its hooks.
type hookStatus struct {
	status        string
	thinkingCount int
}

var (
	hookMu       sync.Mutex
	hookStatuses = map[string]hookStatus{}
)

func recordHookStatus(ptyID, status string) {
	if !IsActive(ptyID) {
		return
	}
	hookMu.Lock()
	entry := hookStatuses[ptyID]
	entry.status = status
	if status == "thinking" {
		entry.thinkingCount++
	}
	hookStatuses[ptyID] = entry
	hookMu.Unlock()
	log.Info("status update", "ptyId", ptyID, "status", status)
	ipc.Push("agent-hook-status", ptyID, status)
}

func getHookStatus(ptyID string) (hookStatus, bool) {
	hookMu.Lock()
	defer hookMu.Unlock()
	s, ok := hookStatuses[ptyID]
	return s, ok
}

func clearHookStatus(ptyID string) {
	hookMu.Lock()
	delete(hookStatuses, ptyID)
	hookMu.Unlock()
}

// AnyThinking is whether any terminal's agent is mid-turn, by what its hooks last said.
func AnyThinking() bool {
	hookMu.Lock()
	defer hookMu.Unlock()
	for _, s := range hookStatuses {
		if s.status == "thinking" {
			return true
		}
	}
	return false
}
