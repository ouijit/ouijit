// Package terminals runs ouid's terminals: each one's PTY lives in an
// ouijit-holder process that outlives ouid, so ouid can restart or update and
// reattach to it; one whose holder is gone starts again where it was.
package terminals

import (
	"bytes"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"math/big"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"syscall"
	"time"
	"unicode/utf8"

	"github.com/ouijit/ouijit/ouid-go/internal/auth"
	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
	"github.com/ouijit/ouijit/ouid-go/internal/logx"
	"github.com/ouijit/ouijit/ouid-go/internal/paths"
)

var log = logx.Scope("pty")

const (
	// As much as the holder keeps, so a restarted ouid has the same history a running one does.
	maxBuffer       = 1024 * 1024
	sigkillGrace    = 3 * time.Second
	screenSaveDelay = 2 * time.Second
	osc133          = "\x1b]133;"
	// A logout or shutdown signals every process at once, so a program can end
	// just before ouid hears it is going down. Whatever ended on its own this
	// recently is kept to start again, rather than taken as ended by the user.
	downGrace = 10 * time.Second
)

type terminal struct {
	record *Record
	link   *link
	pid    int

	// flushMu orders pushes of output against a reconnect's replay of it.
	flushMu sync.Mutex
	mu      sync.Mutex
	chunks  [][]byte
	size    int
	pending [][]byte
	partial []byte
	alt     bool
	cols    int
	rows    int

	screenTimer *time.Timer
	// watchLaunch: a non-zero exit before any OSC 133 counts as the sandbox's launcher failing.
	watchLaunch  bool
	shellStarted bool
	tail         string
}

var (
	mu     sync.Mutex
	active = map[string]*terminal{}
	ending = map[string]*time.Timer{}
)

type OutputListener func(ptyID string, data string)
type ExitListener func(ptyID string, record *Record, status int)
type LostListener func(record *Record)

var (
	listenersMu     sync.Mutex
	outputListeners []OutputListener
	exitListeners   []ExitListener
	lostListeners   []LostListener
)

// OnOutput hears every terminal's output as it arrives, after it is kept for replay.
func OnOutput(l OutputListener) {
	listenersMu.Lock()
	outputListeners = append(outputListeners, l)
	listenersMu.Unlock()
}

// OnExit hears a terminal whose program ended, or that was closed.
func OnExit(l ExitListener) {
	listenersMu.Lock()
	exitListeners = append(exitListeners, l)
	listenersMu.Unlock()
}

// OnLost hears a terminal whose holder went with its program still running.
func OnLost(l LostListener) {
	listenersMu.Lock()
	lostListeners = append(lostListeners, l)
	listenersMu.Unlock()
}

func notifyExit(ptyID string, r *Record, status int) {
	listenersMu.Lock()
	ls := append([]ExitListener{}, exitListeners...)
	listenersMu.Unlock()
	for _, l := range ls {
		l(ptyID, r, status)
	}
}

func generateID(prefix string) string {
	const digits = "0123456789abcdefghijklmnopqrstuvwxyz"
	b := make([]byte, 7)
	for i := range b {
		n, _ := rand.Int(rand.Reader, big.NewInt(int64(len(digits))))
		b[i] = digits[n.Int64()]
	}
	return fmt.Sprintf("%s-%d-%s", prefix, time.Now().UnixMilli(), b)
}

func get(ptyID string) *terminal {
	mu.Lock()
	defer mu.Unlock()
	return active[ptyID]
}

func isCurrent(t *terminal) bool { return get(t.record.PtyID) == t }

// decode turns bytes into text, holding back a character split across chunks.
func (t *terminal) decode(b []byte) string {
	if len(t.partial) > 0 {
		b = append(t.partial, b...)
		t.partial = nil
	}
	cut := len(b)
	for i := len(b) - 1; i >= 0 && i >= len(b)-3; i-- {
		if utf8.RuneStart(b[i]) {
			if !utf8.FullRune(b[i:]) {
				cut = i
			}
			break
		}
	}
	if cut < len(b) {
		t.partial = append([]byte{}, b[cut:]...)
		b = b[:cut]
	}
	return strings.ToValidUTF8(string(b), "\uFFFD")
}

func (t *terminal) trackAlt(data string) {
	on := max(strings.LastIndex(data, "\x1b[?1049h"), strings.LastIndex(data, "\x1b[?47h"))
	off := max(strings.LastIndex(data, "\x1b[?1049l"), strings.LastIndex(data, "\x1b[?47l"))
	if on > off {
		t.alt = true
	} else if off > on {
		t.alt = false
	}
}

// keep adds to the replay buffer; t.mu is held.
func (t *terminal) keep(data string) {
	t.chunks = append(t.chunks, []byte(data))
	t.size += len(data)
	for t.size > maxBuffer {
		excess := t.size - maxBuffer
		if len(t.chunks[0]) <= excess {
			t.size -= len(t.chunks[0])
			t.chunks = t.chunks[1:]
			continue
		}
		// Cut at a character boundary, not inside one.
		for excess < len(t.chunks[0]) && !utf8.RuneStart(t.chunks[0][excess]) {
			excess++
		}
		t.chunks[0] = t.chunks[0][excess:]
		t.size -= excess
	}
	if t.screenTimer == nil {
		t.screenTimer = time.AfterFunc(screenSaveDelay, func() {
			t.mu.Lock()
			t.screenTimer = nil
			out := t.buffered()
			t.mu.Unlock()
			if isCurrent(t) {
				saveScreen(t.record.PtyID, out)
			}
		})
	}
}

func (t *terminal) buffered() []byte { return bytes.Join(t.chunks, nil) }

func (t *terminal) stopScreenTimer() {
	t.mu.Lock()
	if t.screenTimer != nil {
		t.screenTimer.Stop()
		t.screenTimer = nil
	}
	t.mu.Unlock()
}

func (t *terminal) saveScreenNow() {
	t.mu.Lock()
	if t.screenTimer != nil {
		t.screenTimer.Stop()
		t.screenTimer = nil
	}
	out := t.buffered()
	t.mu.Unlock()
	saveScreen(t.record.PtyID, out)
}

// output keeps what the program printed and forwards it; with more already
// arriving, the push waits so a flood goes out in fewer, larger messages.
func (t *terminal) output(data string, more bool) {
	if data != "" {
		t.mu.Lock()
		t.trackAlt(data)
		if t.watchLaunch && !t.shellStarted {
			window := t.tail + data
			if strings.Contains(window, osc133) {
				t.shellStarted = true
			}
			t.tail = window[max(0, len(window)-(len(osc133)-1)):]
		}
		t.keep(data)
		t.pending = append(t.pending, []byte(data))
		t.mu.Unlock()
		listenersMu.Lock()
		ls := append([]OutputListener{}, outputListeners...)
		listenersMu.Unlock()
		for _, l := range ls {
			l(t.record.PtyID, data)
		}
	}
	if !more {
		t.flush()
	}
}

func (t *terminal) flush() {
	t.flushMu.Lock()
	defer t.flushMu.Unlock()
	t.mu.Lock()
	pending := t.pending
	t.pending = nil
	t.mu.Unlock()
	if len(pending) > 0 {
		ipc.Push("pty:data:"+t.record.PtyID, string(bytes.Join(pending, nil)))
	}
}

func holderSocketFor(ptyID string) string {
	b := make([]byte, 6)
	_, _ = rand.Read(b)
	return filepath.Join(paths.SocketDir(), fmt.Sprintf("%s-%s.sock", hex.EncodeToString(b), ptyID[max(0, len(ptyID)-8):]))
}

func defaultShell() string {
	if s := os.Getenv("SHELL"); s != "" {
		return s
	}
	return "/bin/bash"
}

// SpawnExtras are what recovery adds to a spawn.
type SpawnExtras struct {
	// Command runs instead of the options' own, as after a reboot.
	Command *string
	// Preface is output shown before the program's own, such as the screen it had before.
	Preface string
}

type SpawnResult struct {
	Success bool   `json:"success"`
	PtyID   string `json:"ptyId,omitempty"`
	Error   string `json:"error,omitempty"`
}

// Spawn starts a terminal under a holder: the user's shell, with command run
// at its first prompt, in sandbox (nil is the host).
func Spawn(options Options, ptyID string, sandbox *Sandbox, extras SpawnExtras) SpawnResult {
	if strings.HasPrefix(options.Cwd, "ssh://") {
		return SpawnResult{Error: "Not connected to the machine " + options.Cwd + " is on"}
	}
	if ptyID == "" {
		ptyID = generateID("pty")
	}
	scope := auth.Host
	if sandbox != nil {
		scope = auth.Sandbox
	}
	result, err := spawn(options, ptyID, sandbox, scope, extras)
	if err != nil {
		auth.Revoke(ptyID)
		log.Error("spawn failed", "ptyId", ptyID, "error", err.Error())
		return SpawnResult{Error: err.Error()}
	}
	return result
}

var warnedShells sync.Map

func spawn(options Options, ptyID string, sandbox *Sandbox, scope auth.Scope, extras SpawnExtras) (SpawnResult, error) {
	shell := defaultShell()
	env := hostEnv(sandbox)
	env["TERM"] = "xterm-256color"
	merge(env, terminalLocale(env))
	merge(env, options.Env)
	token := auth.Issue(ptyID, scope)
	resumeToken := randomHex(16)
	merge(env, SessionEnv(ptyID, token, env))
	merge(env, sandboxReferenceEnv(sandbox))
	env["OSC7577_TOKEN"] = resumeToken

	command := options.Command
	if extras.Command != nil {
		command = *extras.Command
	}
	l := shellLaunch(shell, command, env["ZDOTDIR"])
	merge(env, l.env)
	if !integrated(shell) {
		if _, warned := warnedShells.LoadOrStore(shell, true); !warned {
			log.Warn("shell has no integration provider", "shell", shell)
			ipc.Push("shell-unsupported", map[string]any{"shell": shell})
		}
	}

	wrapped, env, cwd, err := sandboxLaunch(l, env, sandbox, sandboxTarget{
		projectPath: options.project(), cwd: options.Cwd, taskID: options.TaskID, worktreePath: options.WorktreePath,
	})
	if err != nil {
		if le, ok := err.(*sandboxLaunchError); ok {
			ipc.Push("sandbox-launch-failed", map[string]any{"ptyId": ptyID, "provider": le.provider, "error": le.message})
		}
		return SpawnResult{}, err
	}

	cols, rows := options.Cols, options.Rows
	if cols == 0 {
		cols = 80
	}
	if rows == 0 {
		rows = 24
	}
	socket := holderSocketFor(ptyID)
	lk, w, tail, err := spawnHolder(holderSpawn{
		socket: socket, cols: cols, rows: rows, cwd: cwd, file: wrapped.file, args: wrapped.args, env: environ(env),
	})
	if err != nil {
		return SpawnResult{}, err
	}

	label := options.Label
	if label == "" {
		label = command
	}
	if label == "" {
		label = "Shell"
	}
	record := &Record{
		PtyID:        ptyID,
		Options:      options,
		Sandbox:      sandbox,
		Label:        label,
		Command:      command,
		HolderSocket: socket,
		Token:        token,
		Scope:        string(scope),
		ResumeToken:  resumeToken,
		Cols:         cols,
		Rows:         rows,
		CreatedAt:    time.Now().UTC().Format("2006-01-02T15:04:05.000Z"),
	}
	saveRecord(record)
	t := manage(record, lk, w, sandbox != nil && integrated(shell))
	if extras.Preface != "" {
		t.mu.Lock()
		t.keep(extras.Preface)
		t.mu.Unlock()
	}
	if len(tail) > 0 {
		t.output(t.decode(tail), true)
	}
	start(t)
	log.Info("spawned", "ptyId", ptyID, "shell", shell, "cwd", options.Cwd, "pid", w.Pid, "label", label)
	return SpawnResult{Success: true, PtyID: ptyID}, nil
}

func randomHex(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func manage(record *Record, lk *link, w welcome, watchLaunch bool) *terminal {
	t := &terminal{
		record:       record,
		link:         lk,
		pid:          w.Pid,
		cols:         w.Cols,
		rows:         w.Rows,
		watchLaunch:  watchLaunch,
		shellStarted: !watchLaunch,
	}
	mu.Lock()
	active[record.PtyID] = t
	mu.Unlock()
	return t
}

func start(t *terminal) {
	t.link.start(linkEvents{
		output: func(b []byte, more bool) {
			t.mu.Lock()
			data := t.decode(b)
			t.mu.Unlock()
			t.output(data, more)
		},
		exited: func(e exit) { ended(t, e) },
		closed: func() { lost(t) },
	})
}

// lost is a holder gone with its program still running; its record and
// saved screen stay for recovery to start it again.
func lost(t *terminal) {
	ptyID := t.record.PtyID
	mu.Lock()
	if active[ptyID] != t {
		mu.Unlock()
		return
	}
	delete(active, ptyID)
	mu.Unlock()
	t.saveScreenNow()
	auth.Revoke(ptyID)
	log.Warn("holder lost", "ptyId", ptyID)
	listenersMu.Lock()
	ls := append([]LostListener{}, lostListeners...)
	listenersMu.Unlock()
	for _, l := range ls {
		l(t.record)
	}
}

func ended(t *terminal, e exit) {
	ptyID := t.record.PtyID
	if !isCurrent(t) {
		return
	}
	t.mu.Lock()
	rest := strings.ToValidUTF8(string(t.partial), "\uFFFD")
	t.partial = nil
	t.mu.Unlock()
	t.output(rest, false)
	status := e.status()
	log.Info("exited", "ptyId", ptyID, "status", status)
	ipc.Push("pty:exit:"+ptyID, status)
	t.mu.Lock()
	launcherFailed := t.watchLaunch && t.record.Sandbox != nil && e.Code != 0 && !t.shellStarted
	t.mu.Unlock()
	if launcherFailed {
		log.Error("sandbox launcher exited before starting the shell", "ptyId", ptyID, "provider", t.record.Sandbox.Provider, "exitCode", e.Code)
		ipc.Push("sandbox-launch-failed", map[string]any{"ptyId": ptyID, "provider": t.record.Sandbox.Provider, "exitCode": e.Code})
	}
	mu.Lock()
	delete(active, ptyID)
	mu.Unlock()
	t.stopScreenTimer()
	t.link.release()
	clearHookStatus(ptyID)
	auth.Revoke(ptyID)
	mu.Lock()
	ending[ptyID] = time.AfterFunc(downGrace, func() { forgetEnded(ptyID, t.record, status) })
	mu.Unlock()
}

func forgetEnded(ptyID string, r *Record, status int) {
	mu.Lock()
	if timer, ok := ending[ptyID]; ok {
		timer.Stop()
		delete(ending, ptyID)
	}
	mu.Unlock()
	forgetRecord(ptyID)
	notifyExit(ptyID, r, status)
}

// reattach takes back every terminal a previous ouid left running, and
// returns the records whose holder is gone, for recovery to start again.
func reattach() []*Record {
	var gone []*Record
	for _, record := range loadRecords() {
		if get(record.PtyID) != nil {
			continue
		}
		lk, w, tail, err := attachHolder(record.HolderSocket)
		if err != nil {
			log.Info("holder gone", "ptyId", record.PtyID, "error", err.Error())
			gone = append(gone, record)
			continue
		}
		auth.RegisterStatic(record.Token, record.PtyID, auth.Scope(record.Scope))
		t := manage(record, lk, w, false)
		t.mu.Lock()
		replay := t.decode(tail)
		t.trackAlt(replay)
		t.keep(replay)
		t.mu.Unlock()
		start(t)
		if !w.Exited {
			// A full-screen program repaints on a size change, so its screen is whole again.
			lk.resize(w.Cols, max(1, w.Rows-1))
			time.AfterFunc(50*time.Millisecond, func() { lk.resize(w.Cols, w.Rows) })
		}
		log.Info("reattached", "ptyId", record.PtyID, "pid", w.Pid, "exited", w.Exited)
	}
	return gone
}

// detachAll lets go of every holder, leaving its program running for the next ouid.
func detachAll() {
	mu.Lock()
	for id, timer := range ending {
		timer.Stop()
		delete(ending, id)
	}
	list := make([]*terminal, 0, len(active))
	for _, t := range active {
		list = append(list, t)
	}
	active = map[string]*terminal{}
	mu.Unlock()
	for _, t := range list {
		t.saveScreenNow()
		t.link.on(linkEvents{})
		t.link.detach()
	}
}

// endAll ends every terminal at once, holders included.
func endAll() {
	mu.Lock()
	var pendingEnds []string
	for id := range ending {
		pendingEnds = append(pendingEnds, id)
	}
	list := make([]*terminal, 0, len(active))
	for _, t := range active {
		list = append(list, t)
	}
	active = map[string]*terminal{}
	mu.Unlock()
	for _, id := range pendingEnds {
		mu.Lock()
		timer := ending[id]
		mu.Unlock()
		if timer != nil && timer.Stop() {
			mu.Lock()
			delete(ending, id)
			mu.Unlock()
			forgetRecord(id)
		}
	}
	for _, t := range list {
		t.link.on(linkEvents{})
		t.link.signal(syscall.SIGKILL)
		t.link.release()
		forgetRecord(t.record.PtyID)
		ipc.Push("pty:exit:"+t.record.PtyID, 128+9, map[string]any{"killed": true})
	}
}

type ReconnectResult struct {
	Success        bool   `json:"success"`
	BufferedOutput string `json:"bufferedOutput,omitempty"`
	IsAltScreen    *bool  `json:"isAltScreen,omitempty"`
	LastCols       int    `json:"lastCols,omitempty"`
	LastRows       int    `json:"lastRows,omitempty"`
	Error          string `json:"error,omitempty"`
}

// Reconnect is a terminal's whole history for a window to replay. What was
// waiting to be pushed is dropped, as the replay already holds it.
func Reconnect(ptyID string) ReconnectResult {
	t := get(ptyID)
	if t == nil {
		return ReconnectResult{Error: "PTY " + ptyID + " not found"}
	}
	t.flushMu.Lock()
	defer t.flushMu.Unlock()
	t.mu.Lock()
	defer t.mu.Unlock()
	t.pending = nil
	alt := t.alt
	return ReconnectResult{
		Success:        true,
		BufferedOutput: string(t.buffered()),
		IsAltScreen:    &alt,
		LastCols:       t.cols,
		LastRows:       t.rows,
	}
}

// ActiveSession is a live terminal as a window restores it.
type ActiveSession struct {
	PtyID        string   `json:"ptyId"`
	ProjectPath  string   `json:"projectPath"`
	Command      string   `json:"command"`
	Label        string   `json:"label"`
	TaskID       *int     `json:"taskId,omitempty"`
	WorktreePath string   `json:"worktreePath,omitempty"`
	IsRunner     bool     `json:"isRunner"`
	ParentPtyID  string   `json:"parentPtyId,omitempty"`
	AskID        string   `json:"askId,omitempty"`
	Sandbox      *Sandbox `json:"sandbox,omitempty"`
	pid          int
}

func Active() []ActiveSession {
	mu.Lock()
	list := make([]*terminal, 0, len(active))
	for _, t := range active {
		list = append(list, t)
	}
	mu.Unlock()
	sort.Slice(list, func(i, j int) bool { return list[i].record.CreatedAt < list[j].record.CreatedAt })
	out := make([]ActiveSession, 0, len(list))
	for _, t := range list {
		t.mu.Lock()
		r := *t.record
		t.mu.Unlock()
		out = append(out, ActiveSession{
			PtyID:        r.PtyID,
			ProjectPath:  r.Options.project(),
			Command:      r.Command,
			Label:        r.Label,
			TaskID:       r.Options.TaskID,
			WorktreePath: r.Options.WorktreePath,
			IsRunner:     r.Options.IsRunner,
			ParentPtyID:  r.Options.ParentPtyID,
			AskID:        r.Options.AskID,
			Sandbox:      r.Sandbox,
			pid:          t.pid,
		})
	}
	return out
}

func IsActive(ptyID string) bool { return get(ptyID) != nil }

// SetLabel renames a terminal, kept in its record so it reopens with the name.
func SetLabel(ptyID, label string) {
	t := get(ptyID)
	if t == nil {
		return
	}
	t.mu.Lock()
	t.record.Label = label
	r := *t.record
	t.mu.Unlock()
	saveRecord(&r)
}

// CallerTerminal is the terminal a pty's commands speak for: a runner's parent.
func CallerTerminal(ptyID string) string {
	if t := get(ptyID); t != nil && t.record.Options.IsRunner && t.record.Options.ParentPtyID != "" {
		return t.record.Options.ParentPtyID
	}
	return ptyID
}

// SpawnContext is what a sandbox needs to wrap a command run inside a terminal.
type SpawnContext struct {
	ProjectPath  string
	TaskID       *int
	WorktreePath string
	Sandbox      *Sandbox
}

func Context(ptyID string) (SpawnContext, bool) {
	t := get(ptyID)
	if t == nil {
		return SpawnContext{}, false
	}
	o := t.record.Options
	return SpawnContext{ProjectPath: o.project(), TaskID: o.TaskID, WorktreePath: o.WorktreePath, Sandbox: t.record.Sandbox}, true
}

// Pid is the terminal's first process, which every program it starts descends from.
func Pid(ptyID string) int {
	if t := get(ptyID); t != nil {
		return t.pid
	}
	return 0
}

func resumeToken(ptyID string) string {
	if t := get(ptyID); t != nil {
		return t.record.ResumeToken
	}
	return ""
}

func Write(ptyID string, data []byte) {
	if t := get(ptyID); t != nil {
		t.link.input(data)
	}
}

func Resize(ptyID string, cols, rows int) {
	t := get(ptyID)
	if t == nil {
		return
	}
	t.link.resize(cols, rows)
	t.mu.Lock()
	t.cols, t.rows = cols, rows
	t.record.Cols, t.record.Rows = cols, rows
	t.mu.Unlock()
}

// Kill ends a terminal: its whole process group, so what the shell started
// goes with it, and after a grace period by force.
func Kill(ptyID string) {
	mu.Lock()
	t := active[ptyID]
	if t == nil {
		mu.Unlock()
		return
	}
	delete(active, ptyID)
	mu.Unlock()
	log.Info("killing", "ptyId", ptyID, "pid", t.pid)
	lk := t.link
	force := time.AfterFunc(sigkillGrace, func() {
		lk.signal(syscall.SIGKILL)
		lk.release()
	})
	lk.on(linkEvents{
		exited: func(exit) { lk.release() },
		closed: func() { force.Stop() },
	})
	lk.signal(syscall.SIGHUP)
	t.stopScreenTimer()
	forgetRecord(ptyID)
	clearHookStatus(ptyID)
	auth.Revoke(ptyID)
	status := 128 + int(syscall.SIGHUP)
	t.flush()
	ipc.Push("pty:exit:"+ptyID, status, map[string]any{"killed": true})
	notifyExit(ptyID, t.record, status)
}
