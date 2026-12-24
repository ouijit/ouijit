package health

import (
	"fmt"
	"os"
	"os/exec"
	"runtime"
	"slices"
	"strconv"
	"sync"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/core"
	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
	"github.com/ouijit/ouijit/ouid-go/internal/sessions"
	"github.com/ouijit/ouijit/ouid-go/internal/store"
)

// "Keep awake while agents work": while the setting is on and an agent here
// has a turn running, idle sleep is held off by a child process that holds
// it, caffeinate or systemd-inhibit, which a closed lid on battery overrides.

const keepAwakeKey = "power:keepAwake"

// WorkingHere counts agents with a turn running on this computer; WorkingElsewhere
// names other machines where agents are. The chats and machines slices may replace them.
var (
	WorkingHere = func() int {
		n := 0
		for _, s := range sessions.List() {
			if s.AgentStatus != nil && *s.AgentStatus == "thinking" {
				n++
			}
		}
		return n
	}
	WorkingElsewhere = func() []string { return nil }
)

type KeepAwakeStatus struct {
	On        bool     `json:"on"`
	Here      int      `json:"here"`
	Elsewhere []string `json:"elsewhere"`
}

var (
	powerMu   sync.Mutex
	status    = KeepAwakeStatus{Elsewhere: []string{}}
	elsewhere = []string{}
	hold      *exec.Cmd
)

func init() {
	ipc.Handle("power:status", func(ipc.Args) (any, error) {
		powerMu.Lock()
		defer powerMu.Unlock()
		return status, nil
	})
	core.AfterTerminals(func() { go keepAwake() })
	core.AtStop(90, func(core.How) { release() })
}

func keepAwake() {
	tick := 0
	for range time.Tick(2 * time.Second) {
		UpdateKeepAwake(tick%5 == 0)
		tick++
	}
}

// UpdateKeepAwake holds or releases sleep as the setting and the agents now
// working say, and tells clients when that changed.
func UpdateKeepAwake(remote bool) {
	value, _ := store.GlobalSetting(keepAwakeKey)
	on := value == "1"
	here := WorkingHere()
	if remote {
		found := WorkingElsewhere()
		if found == nil {
			found = []string{}
		}
		powerMu.Lock()
		elsewhere = found
		powerMu.Unlock()
	}
	if on && here > 0 {
		holdOff(here)
	} else {
		release()
	}
	powerMu.Lock()
	next := KeepAwakeStatus{On: on, Here: here, Elsewhere: elsewhere}
	changed := next.On != status.On || next.Here != status.Here || !slices.Equal(next.Elsewhere, status.Elsewhere)
	status = next
	powerMu.Unlock()
	if changed {
		ipc.Push("power:changed", next)
	}
}

func holdOff(working int) {
	powerMu.Lock()
	defer powerMu.Unlock()
	if hold != nil {
		return
	}
	pid := strconv.Itoa(os.Getpid())
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "darwin":
		cmd = exec.Command("/usr/bin/caffeinate", "-i", "-w", pid)
	case "linux":
		cmd = exec.Command("systemd-inhibit", "--what=idle", "--why=Agents are working", "tail", "--pid="+pid, "-f", "/dev/null")
	default:
		return
	}
	if err := cmd.Start(); err != nil {
		log.Warn("could not hold off sleep", "error", err.Error())
		return
	}
	hold = cmd
	go func() { _ = cmd.Wait() }()
	log.Info("holding off idle sleep", "reason", fmt.Sprintf("Ouijit: %d %s working", working, plural(working)))
}

func plural(n int) string {
	if n == 1 {
		return "agent"
	}
	return "agents"
}

func release() {
	powerMu.Lock()
	defer powerMu.Unlock()
	if hold == nil {
		return
	}
	_ = hold.Process.Kill()
	hold = nil
	log.Info("letting the machine sleep")
}
