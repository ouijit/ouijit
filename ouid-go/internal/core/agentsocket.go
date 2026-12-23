package core

import (
	"fmt"
	"net"
	"os"
	"path/filepath"
	"sync"
	"syscall"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/paths"
)

// The SSH agent a connection forwards, at one path that outlives it. Each SSH
// login gets its own SSH_AUTH_SOCK, gone when that login ends, but a terminal
// started under one runs on after it. So sessions are given
// <ouid dir>/agent.sock, a symlink kept pointed at a live agent: the newest
// connection's that still answers, else a path that does not exist, so ssh in
// a session fails as it would with no agent rather than hanging.

var (
	agentMu    sync.Mutex
	registered []string
	watching   bool
)

func AgentSocketPath() string { return filepath.Join(paths.OuidDir(), "agent.sock") }

// SessionAgentSocket is the stable path for a session's SSH_AUTH_SOCK, once any connection has brought an agent.
func SessionAgentSocket() string {
	if _, err := os.Readlink(AgentSocketPath()); err != nil {
		return ""
	}
	return AgentSocketPath()
}

// RegisterAgentSocket adds an agent a connection brought. sshd removes the
// socket when that login ends, which is how it is let go: the next check finds it gone.
func RegisterAgentSocket(socket string) {
	agentMu.Lock()
	for i, s := range registered {
		if s == socket {
			registered = append(registered[:i], registered[i+1:]...)
			break
		}
	}
	registered = append(registered, socket)
	start := !watching
	watching = true
	agentMu.Unlock()
	if start {
		go func() {
			for range time.Tick(5 * time.Second) {
				refreshAgentSocket()
			}
		}()
	}
	refreshAgentSocket()
}

func refreshAgentSocket() {
	agentMu.Lock()
	defer agentMu.Unlock()
	for i := len(registered) - 1; i >= 0; i-- {
		if agentAnswers(registered[i]) {
			publishAgent(registered[i])
			return
		}
		registered = append(registered[:i], registered[i+1:]...)
	}
	publishAgent(AgentSocketPath() + ".unavailable")
}

func agentAnswers(socket string) bool {
	info, err := os.Stat(socket)
	if err != nil || info.Mode()&os.ModeSocket == 0 {
		return false
	}
	if st, ok := info.Sys().(*syscall.Stat_t); !ok || int(st.Uid) != os.Getuid() {
		return false
	}
	conn, err := net.DialTimeout("unix", socket, time.Second)
	if err != nil {
		return false
	}
	conn.Close()
	return true
}

// publishAgent swaps the link in one rename, so a session never reads it half made.
func publishAgent(target string) {
	link := AgentSocketPath()
	if current, err := os.Readlink(link); err == nil && current == target {
		return
	}
	next := filepath.Join(filepath.Dir(link), fmt.Sprintf(".agent.%d.new", os.Getpid()))
	_ = os.Remove(next)
	if os.Symlink(target, next) == nil {
		_ = os.Rename(next, link)
	}
}
