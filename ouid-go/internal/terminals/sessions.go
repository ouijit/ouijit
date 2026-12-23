package terminals

import (
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/sessions"
	"github.com/ouijit/ouijit/ouid-go/internal/store"
)

const termGrace = 4 * time.Second

func listed() []sessions.Session {
	var out []sessions.Session
	for _, a := range Active() {
		s := sessions.Session{
			PtyID:        a.PtyID,
			Surface:      "terminal",
			Label:        a.Label,
			ProjectPath:  a.ProjectPath,
			TaskID:       a.TaskID,
			WorktreePath: a.WorktreePath,
			IsRunner:     a.IsRunner,
			ParentPtyID:  a.ParentPtyID,
		}
		if a.Sandbox != nil {
			s.Sandbox = map[string]any{"provider": a.Sandbox.Provider, "settings": a.Sandbox.Settings}
		}
		if hook, ok := getHookStatus(a.PtyID); ok {
			status := hook.status
			s.AgentStatus = &status
		}
		out = append(out, s)
	}
	return out
}

func localName() string {
	if runtime.GOOS == "darwin" {
		return "This Mac"
	}
	return "This computer"
}

func labelFor(projectPath, label string) string {
	project := filepath.Base(projectPath)
	if label == "" {
		return project
	}
	return project + " / " + label
}

type sessionItem struct {
	Label       string `json:"label"`
	ProjectPath string `json:"projectPath"`
	SessionID   string `json:"sessionId"`
	Working     *bool  `json:"working,omitempty"`
}

// MachineSessions is what runs on one machine, as the window's machine list counts it.
type MachineSessions struct {
	Host      *string       `json:"host"`
	Name      string        `json:"name"`
	Agents    int           `json:"agents"`
	Working   int           `json:"working"`
	Terminals int           `json:"terminals"`
	Waiting   []sessionItem `json:"waiting"`
	Sessions  []sessionItem `json:"sessions"`
}

func LocalSessions() MachineSessions {
	result := MachineSessions{Name: localName(), Waiting: []sessionItem{}, Sessions: []sessionItem{}}
	for _, a := range Active() {
		hook, isAgent := getHookStatus(a.PtyID)
		working := hook.status == "thinking"
		item := sessionItem{Label: labelFor(a.ProjectPath, a.Label), ProjectPath: a.ProjectPath, SessionID: a.PtyID}
		if isAgent {
			result.Agents++
		} else {
			result.Terminals++
		}
		if working {
			result.Working++
		}
		if hook.status == "ready" && hook.thinkingCount > 0 {
			result.Waiting = append(result.Waiting, item)
		}
		if !a.IsRunner {
			item.Working = &working
			result.Sessions = append(result.Sessions, item)
		}
	}
	for _, s := range sessions.List() {
		if s.Surface != "chat" || s.Role == "home" {
			continue
		}
		working := s.Working
		item := sessionItem{Label: labelFor(s.ProjectPath, s.Label), ProjectPath: s.ProjectPath, SessionID: s.PtyID}
		result.Agents++
		if working {
			result.Working++
		}
		if s.Awaiting {
			result.Waiting = append(result.Waiting, item)
		}
		item.Working = &working
		result.Sessions = append(result.Sessions, item)
	}
	return result
}

func chatSessions(matches func(string) bool) []sessions.Session {
	var out []sessions.Session
	for _, s := range sessions.List() {
		if s.Surface == "chat" && matches(s.ProjectPath) {
			out = append(out, s)
		}
	}
	return out
}

// StopLocal ends every terminal and chat on this machine with whatever each
// started: a terminal's whole process tree, not only its group, since a
// program can leave the group and keep running. It returns how many are left.
func StopLocal() int {
	ptys := Active()
	var roots []int
	for _, a := range ptys {
		if a.pid > 0 {
			roots = append(roots, a.pid)
		}
	}
	tree := append(roots, descendants(roots)...)
	log.Info("stopping every session", "terminals", len(ptys))
	for _, a := range ptys {
		Kill(a.PtyID)
	}
	sessions.End(chatSessions(func(string) bool { return true }))

	signalAll(living(tree), syscall.SIGTERM)
	for waited := time.Duration(0); waited < termGrace && len(living(tree)) > 0; waited += 200 * time.Millisecond {
		time.Sleep(200 * time.Millisecond)
	}
	signalAll(living(tree), syscall.SIGKILL)
	for waited := time.Duration(0); waited < 2*time.Second && len(living(tree)) > 0; waited += 100 * time.Millisecond {
		time.Sleep(100 * time.Millisecond)
	}
	left := len(Active()) + len(chatSessions(func(string) bool { return true }))
	if survivors := living(tree); len(survivors) > 0 {
		left++
		log.Warn("sessions left after stopping", "left", left, "survivors", survivors)
	}
	return left
}

// descendants are every process below roots, as ps shows the tree now.
func descendants(roots []int) []int {
	if len(roots) == 0 {
		return nil
	}
	out, err := exec.Command("ps", "-A", "-o", "pid=,ppid=").Output()
	if err != nil {
		return nil
	}
	children := map[int][]int{}
	for _, line := range strings.Split(string(out), "\n") {
		f := strings.Fields(line)
		if len(f) != 2 {
			continue
		}
		pid, _ := strconv.Atoi(f[0])
		ppid, _ := strconv.Atoi(f[1])
		children[ppid] = append(children[ppid], pid)
	}
	seen := map[int]bool{}
	var found []int
	queue := append([]int{}, roots...)
	for len(queue) > 0 {
		next := queue[0]
		queue = queue[1:]
		for _, child := range children[next] {
			if !seen[child] {
				seen[child] = true
				found = append(found, child)
				queue = append(queue, child)
			}
		}
	}
	return found
}

func alive(pid int) bool {
	err := syscall.Kill(pid, 0)
	return err == nil || err == syscall.EPERM
}

func living(pids []int) []int {
	var out []int
	for _, pid := range pids {
		if alive(pid) {
			out = append(out, pid)
		}
	}
	return out
}

func signalAll(pids []int, sig syscall.Signal) {
	for _, pid := range pids {
		_ = syscall.Kill(pid, sig)
	}
}

func projectRegistered(projectPath string) bool {
	var n int
	_ = store.DB().QueryRow(`SELECT COUNT(*) FROM projects WHERE path = ?`, projectPath).Scan(&n)
	return n > 0
}

// projectGone is whether a session's folder belongs to no project now; Chat's folder is never one.
func projectGone(projectPath string) bool {
	chat := homeChatDir()
	if projectPath == chat || strings.HasPrefix(projectPath, chat+"/") {
		return false
	}
	return !projectRegistered(projectPath)
}
