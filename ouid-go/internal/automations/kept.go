package automations

import (
	"fmt"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/api"
	"github.com/ouijit/ouijit/ouid-go/internal/auth"
)

const (
	firstBackoff = time.Second
	maxBackoff   = 5 * time.Minute
	// A run this long counts as having settled, and the backoff starts over.
	settledRun    = time.Minute
	crashWindow   = 10 * time.Minute
	crashesToFail = 5
	keptLogLines  = 500
)

type kept struct {
	id      string
	command string
	proc    *runningCommand
	since   time.Time
	crashes []time.Time
	backoff time.Duration
	timer   *time.Timer
	lines   []string
	stopped bool
	detail  string
}

var keptMu sync.Mutex
var keptByID = map[string]*kept{}

func keptCommand(d *Definition) string {
	if d.State != "active" {
		return ""
	}
	if e := d.endpoint(); e != nil {
		return strings.TrimSpace(e.KeepRunning)
	}
	return ""
}

func keptTokenID(id string) string { return "kept-" + id }

// syncKept starts the commands active automations keep running and stops the rest.
func syncKept() {
	wanted := map[string]string{}
	for _, d := range listDefinitions() {
		if c := keptCommand(d); c != "" {
			wanted[d.ID] = c
		}
	}
	keptMu.Lock()
	defer keptMu.Unlock()
	for id, k := range keptByID {
		if wanted[id] != k.command {
			stopKeptLocked(k)
		}
	}
	for id, command := range wanted {
		if keptByID[id] == nil {
			k := &kept{id: id, command: command, backoff: firstBackoff}
			keptByID[id] = k
			go launchKept(k)
		}
	}
}

func stopAllKept() {
	keptMu.Lock()
	defer keptMu.Unlock()
	for _, k := range keptByID {
		stopKeptLocked(k)
	}
}

func stopKeptLocked(k *kept) {
	k.stopped = true
	if k.timer != nil {
		k.timer.Stop()
	}
	if k.proc != nil && k.proc.cmd.Process != nil {
		_ = k.proc.cmd.Process.Signal(syscall.SIGTERM)
	}
	auth.Revoke(keptTokenID(k.id))
	delete(keptByID, k.id)
}

func (k *kept) remember(text string) {
	keptMu.Lock()
	defer keptMu.Unlock()
	k.rememberLocked(text)
}

func (k *kept) rememberLocked(text string) {
	for _, line := range strings.Split(text, "\n") {
		if line != "" {
			k.lines = append(k.lines, line)
		}
	}
	if len(k.lines) > keptLogLines {
		k.lines = k.lines[len(k.lines)-keptLogLines:]
	}
}

type keptWriter struct{ k *kept }

func (w keptWriter) Write(p []byte) (int, error) {
	w.k.remember(string(p))
	return len(p), nil
}

func launchKept(k *kept) {
	keptMu.Lock()
	if k.stopped {
		keptMu.Unlock()
		return
	}
	keptMu.Unlock()
	err := func() error {
		d, err := requireDefinition(k.id)
		if err != nil {
			return err
		}
		token := auth.Issue(keptTokenID(k.id), tokenScope(d))
		cmd, err := shellCommand(d, k.command, sessionEnv(keptTokenID(k.id), token))
		if err != nil {
			return err
		}
		cmd.SysProcAttr = nil
		w := keptWriter{k}
		cmd.Stdout, cmd.Stderr = w, w
		keptMu.Lock()
		if k.stopped {
			keptMu.Unlock()
			return nil
		}
		if err := cmd.Start(); err != nil {
			keptMu.Unlock()
			return err
		}
		k.proc, k.since, k.detail = &runningCommand{cmd}, time.Now(), ""
		keptMu.Unlock()
		go func() {
			_ = cmd.Wait()
			status := "with no status"
			if ws, ok := cmd.ProcessState.Sys().(syscall.WaitStatus); ok && ws.Signaled() {
				status = signalName(ws.Signal())
			} else if code := cmd.ProcessState.ExitCode(); code >= 0 {
				status = fmt.Sprintf("with %d", code)
			}
			keptExited(k, status)
		}()
		return nil
	}()
	if err != nil {
		keptMu.Lock()
		k.detail = err.Error()
		k.rememberLocked("! " + k.detail)
		keptMu.Unlock()
		keptExited(k, "with no status")
	}
}

func keptExited(k *kept, status string) {
	keptMu.Lock()
	if k.stopped {
		keptMu.Unlock()
		return
	}
	now := time.Now()
	var ran time.Duration
	if !k.since.IsZero() {
		ran = now.Sub(k.since)
	}
	k.proc, k.since = nil, time.Time{}
	k.rememberLocked("! exited " + status)
	k.crashes = append(recentCrashes(k, now), now)
	if len(k.crashes) >= crashesToFail {
		k.detail = fmt.Sprintf("Its kept command crashed %d times in 10 minutes", crashesToFail)
		detail := k.detail
		stopKeptLocked(k)
		keptMu.Unlock()
		log.Warn("kept command keeps crashing; pausing its automation", "id", k.id)
		ms := now.UnixMilli()
		updateState(k.id, func(s *stateRow) { s.FailingSince, s.Reason = &ms, &detail })
		_, _ = setStoredState(k.id, "failed")
		name := k.id
		if d, _ := readDefinition(k.id); d != nil {
			name = d.Name
		}
		WakeFollower(automationKey(k.id), fmt.Sprintf("The automation %s (%s) is Failed: %s", name, k.id, detail),
			name+" is Failed")
		return
	}
	if ran >= settledRun {
		k.backoff = firstBackoff
	}
	wait := k.backoff
	k.backoff = min(k.backoff*2, maxBackoff)
	k.timer = time.AfterFunc(wait, func() { launchKept(k) })
	keptMu.Unlock()
}

func recentCrashes(k *kept, now time.Time) []time.Time {
	var out []time.Time
	for _, at := range k.crashes {
		if now.Sub(at) < crashWindow {
			out = append(out, at)
		}
	}
	return out
}

// keptRestarting is a kept command restarting more than once in ten minutes: still running, but Degraded.
func keptRestarting(id string) bool {
	keptMu.Lock()
	defer keptMu.Unlock()
	k := keptByID[id]
	return k != nil && len(recentCrashes(k, time.Now())) > 1
}

func keptStatus(id string) KeptStatus {
	keptMu.Lock()
	defer keptMu.Unlock()
	k := keptByID[id]
	if k == nil {
		return KeptStatus{}
	}
	s := KeptStatus{Restarts: len(recentCrashes(k, time.Now())), Detail: k.detail}
	if !k.since.IsZero() {
		ms := k.since.UnixMilli()
		s.Since = &ms
	}
	return s
}

func keptLog(id string, limit int) (any, error) {
	d, err := requireDefinition(id)
	if err != nil {
		return nil, err
	}
	if e := d.endpoint(); e == nil || e.KeepRunning == "" {
		return nil, api.Errorf(400, "%s keeps no command running", id)
	}
	keptMu.Lock()
	defer keptMu.Unlock()
	lines := []string{}
	running := false
	if k := keptByID[id]; k != nil {
		lines = k.lines
		if len(lines) > limit {
			lines = lines[len(lines)-limit:]
		}
		lines = append([]string{}, lines...)
		running = k.proc != nil
	}
	return map[string]any{"lines": lines, "running": running}, nil
}
