package agent

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/paths"
)

// The Agent SDK this build ships needs a CLI at least this new for canUseTool and session state events.
const claudeMinVersion = "2.1.200"

// helper is the Node process that runs Claude Code chats through the Claude
// Agent SDK, which has no other implementation; ouid-go/helper/README.md is
// what crosses between it and the server.
type helper struct {
	mu       sync.Mutex
	proc     *Process
	nextID   int64
	pending  map[string]chan helperReply
	sessions map[string]*ClaudeSession
}

type helperReply struct {
	Result json.RawMessage
	Err    error
}

var claudeHelper = &helper{pending: map[string]chan helperReply{}, sessions: map[string]*ClaudeSession{}}

// HelperScript is the bundled Node helper that runs Claude Code chats.
func HelperScript() string {
	if p := os.Getenv("OUID_CLAUDE_HELPER"); p != "" {
		return p
	}
	if exe, err := os.Executable(); err == nil {
		exe, _ = filepath.EvalSymlinks(exe)
		if p := filepath.Join(filepath.Dir(exe), "claude-helper.cjs"); fileExists(p) {
			return p
		}
	}
	return filepath.Join(paths.Resources(), "claude-helper.cjs")
}

// nodeBinary is OUID_NODE, else the Node an install on another machine put beside ouid, else the one on PATH.
func nodeBinary() string {
	if p := os.Getenv("OUID_NODE"); p != "" {
		return p
	}
	if exe, err := os.Executable(); err == nil {
		exe, _ = filepath.EvalSymlinks(exe)
		if p := filepath.Join(filepath.Dir(exe), "node", "bin", "node"); fileExists(p) {
			return p
		}
	}
	if p, err := exec.LookPath("node"); err == nil {
		return p
	}
	return "node"
}

func fileExists(p string) bool {
	_, err := os.Stat(p)
	return err == nil
}

// helperEnv is ouid's own, without what marks a test run: the helper spawns only launches the server made.
func helperEnv() map[string]string {
	env := map[string]string{}
	for _, kv := range os.Environ() {
		k, v, ok := strings.Cut(kv, "=")
		if ok && !strings.HasPrefix(k, "OUIJIT_E2E") {
			env[k] = v
		}
	}
	return env
}

func (h *helper) ensure() (*Process, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.proc != nil && !h.proc.Exited() {
		return h.proc, nil
	}
	proc, err := StartProcess(Launch{File: nodeBinary(), Args: []string{HelperScript()}, Cwd: paths.Home(), Env: helperEnv()})
	if err != nil {
		return nil, fmt.Errorf("Claude's helper did not start: %w", err)
	}
	h.proc = proc
	go h.read(proc)
	return proc, nil
}

func (h *helper) read(proc *Process) {
	Lines(proc.Stdout, h.receive)
	<-proc.Done()
	detail := proc.StderrTail()
	if detail == "" {
		detail = fmt.Sprintf("Claude's helper exited (code %s)", exitWords(proc.ExitCode()))
	}
	h.mu.Lock()
	if h.proc == proc {
		h.proc = nil
	}
	pending, sessions := h.pending, h.sessions
	h.pending, h.sessions = map[string]chan helperReply{}, map[string]*ClaudeSession{}
	h.mu.Unlock()
	for _, ch := range pending {
		ch <- helperReply{Err: errors.New(detail)}
	}
	for _, s := range sessions {
		if !s.isClosing() {
			s.sink.Session(Patch{"status": "error", "statusDetail": detail})
		}
	}
}

func (h *helper) send(msg map[string]any) error {
	proc, err := h.ensure()
	if err != nil {
		return err
	}
	b, _ := json.Marshal(msg)
	h.mu.Lock()
	defer h.mu.Unlock()
	_, err = proc.Stdin.Write(append(b, '\n'))
	return err
}

func (h *helper) call(msg map[string]any) (json.RawMessage, error) {
	if _, err := h.ensure(); err != nil {
		return nil, err
	}
	h.mu.Lock()
	h.nextID++
	id := fmt.Sprint(h.nextID)
	ch := make(chan helperReply, 1)
	h.pending[id] = ch
	h.mu.Unlock()
	msg["id"] = id
	if err := h.send(msg); err != nil {
		h.mu.Lock()
		delete(h.pending, id)
		h.mu.Unlock()
		return nil, err
	}
	r := <-ch
	return r.Result, r.Err
}

func (h *helper) receive(line string) {
	var msg struct {
		ID      string            `json:"id"`
		Result  json.RawMessage   `json:"result"`
		Error   *string           `json:"error"`
		Session string            `json:"session"`
		Sink    string            `json:"sink"`
		Args    []json.RawMessage `json:"args"`
		Ask     string            `json:"ask"`
		Spawn   string            `json:"spawn"`
		Request json.RawMessage   `json:"request"`
	}
	if json.Unmarshal([]byte(line), &msg) != nil {
		return
	}
	if msg.ID != "" {
		h.mu.Lock()
		ch := h.pending[msg.ID]
		delete(h.pending, msg.ID)
		h.mu.Unlock()
		if ch == nil {
			return
		}
		if msg.Error != nil {
			ch <- helperReply{Err: errors.New(*msg.Error)}
		} else {
			ch <- helperReply{Result: msg.Result}
		}
		return
	}
	h.mu.Lock()
	s := h.sessions[msg.Session]
	h.mu.Unlock()
	if s == nil {
		return
	}
	switch {
	case msg.Ask != "":
		var request Node
		_ = json.Unmarshal(msg.Request, &request)
		go func() {
			answer := s.sink.Ask(request)
			_ = h.send(map[string]any{"op": "answer", "ask": msg.Ask, "answer": answer})
		}()
	case msg.Spawn != "":
		var spawn Spawn
		_ = json.Unmarshal(msg.Request, &spawn)
		go func() {
			launch, err := s.launch(spawn)
			if err != nil {
				_ = h.send(map[string]any{"op": "launched", "spawn": msg.Spawn, "error": err.Error()})
				return
			}
			_ = h.send(map[string]any{"op": "launched", "spawn": msg.Spawn, "launch": launch})
		}()
	case msg.Sink != "":
		s.deliver(msg.Sink, msg.Args)
	}
}

// StopHelper ends the helper and every Claude Code process it started.
func StopHelper() {
	claudeHelper.mu.Lock()
	proc := claudeHelper.proc
	claudeHelper.mu.Unlock()
	if proc != nil {
		proc.Kill(syscall.SIGTERM)
	}
}

// ClaudeSession is a Claude Code chat running in the helper.
type ClaudeSession struct {
	id          string
	sink        Sink
	launch      func(Spawn) (Launch, error)
	caps        map[string]any
	modeMidTurn bool
	mu          sync.Mutex
	closing     bool
}

func (s *ClaudeSession) isClosing() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.closing
}

func arg[T any](args []json.RawMessage, i int) T {
	var v T
	if i < len(args) {
		_ = json.Unmarshal(args[i], &v)
	}
	return v
}

func (s *ClaudeSession) deliver(kind string, args []json.RawMessage) {
	switch kind {
	case "node":
		s.sink.Node(arg[Node](args, 0))
	case "append":
		s.sink.Append(arg[string](args, 0), arg[string](args, 1), arg[string](args, 2))
	case "remove":
		s.sink.Remove(arg[[]string](args, 0))
	case "read":
		s.sink.Read(arg[string](args, 0))
	case "session":
		s.sink.Session(arg[Patch](args, 0))
	case "history":
		s.sink.History(arg[[]Node](args, 0))
	case "reset":
		s.sink.Reset()
	case "relaunch":
		s.sink.Relaunch()
	case "log":
		var kv []any
		for k, v := range arg[map[string]any](args, 1) {
			kv = append(kv, k, v)
		}
		s.sink.Log(arg[string](args, 0), kv...)
	}
}

func (s *ClaudeSession) invoke(method string, args ...any) (json.RawMessage, error) {
	if args == nil {
		args = []any{}
	}
	return claudeHelper.call(map[string]any{"op": "call", "session": s.id, "method": method, "args": args})
}

func (s *ClaudeSession) do(method string, args ...any) error {
	_, err := s.invoke(method, args...)
	return err
}

func (s *ClaudeSession) Capabilities() map[string]any       { return copyMap(s.caps) }
func (s *ClaudeSession) ModeMidTurn() bool                  { return s.modeMidTurn }
func (s *ClaudeSession) Prompt(in UserInput) error          { return s.do("prompt", in) }
func (s *ClaudeSession) Send(in UserInput, d string) error  { return s.do("send", in, d) }
func (s *ClaudeSession) Interrupt() error                   { return s.do("interrupt") }
func (s *ClaudeSession) SetModel(model string) error        { return s.do("setModel", model) }
func (s *ClaudeSession) SetEffort(effort string) error      { return s.do("setEffort", effort) }
func (s *ClaudeSession) SetMode(mode string) error          { return s.do("setMode", mode) }
func (s *ClaudeSession) Rewind(userMessageID string) error  { return s.do("rewind", userMessageID) }
func (s *ClaudeSession) StopBackground(taskID string) error { return s.do("stopBackground", taskID) }

func (s *ClaudeSession) Compact(instructions string) error {
	if instructions == "" {
		return s.do("compact")
	}
	return s.do("compact", instructions)
}

func (s *ClaudeSession) BackgroundOutput(taskID string) (string, error) {
	raw, err := s.invoke("backgroundOutput", taskID)
	var out string
	_ = json.Unmarshal(raw, &out)
	return out, err
}

func (s *ClaudeSession) Mcp(action map[string]any) (string, error) {
	raw, err := s.invoke("mcp", action)
	var page string
	_ = json.Unmarshal(raw, &page)
	return page, err
}

func (s *ClaudeSession) Close() error {
	s.mu.Lock()
	if s.closing {
		s.mu.Unlock()
		return nil
	}
	s.closing = true
	s.mu.Unlock()
	done := make(chan error, 1)
	go func() { done <- s.do("close") }()
	var err error
	select {
	case err = <-done:
	case <-time.After(10 * time.Second):
		_ = claudeHelper.send(map[string]any{"op": "kill", "session": s.id, "signal": "SIGKILL"})
	}
	claudeHelper.mu.Lock()
	delete(claudeHelper.sessions, s.id)
	claudeHelper.mu.Unlock()
	return err
}

type claudeDriver struct{}

func (claudeDriver) ID() string    { return "claude" }
func (claudeDriver) Label() string { return "Claude Code" }

func (claudeDriver) OneShot(prompt string) *Spawn {
	binary := ResolveBinary("claude")
	if binary == "" {
		return nil
	}
	return &Spawn{Command: binary, Args: []string{"-p", "--model", "haiku", "--tools", "", "--no-session-persistence",
		"--disable-slash-commands", "--strict-mcp-config", prompt}}
}

func (claudeDriver) Probe() Probe {
	binary := ResolveBinary("claude")
	if binary == "" {
		return Probe{Installed: false, Problem: "Claude Code is not installed. Install it from claude.com/claude-code."}
	}
	version := BinaryVersion(binary)
	if version != "" && CompareVersions(version, claudeMinVersion) < 0 {
		return Probe{Installed: true, Version: version,
			Problem: fmt.Sprintf("Chat needs Claude Code %s or newer; %s is installed.", claudeMinVersion, version)}
	}
	probe := Probe{Installed: true, Version: version, Login: ShellWord(binary) + " auth login"}
	if out, _, ran := RunStatus(binary, "auth", "status"); ran {
		var status struct {
			LoggedIn *bool `json:"loggedIn"`
		}
		if json.Unmarshal([]byte(out), &status) == nil && status.LoggedIn != nil {
			probe.LoggedIn = status.LoggedIn
		}
	}
	return probe
}

var claudeSessions int64
var claudeSessionsMu sync.Mutex

func (claudeDriver) Start(ctx Context) (Session, error) {
	binary := ResolveBinary("claude")
	if binary == "" {
		return nil, errors.New("Claude Code is not installed")
	}
	claudeSessionsMu.Lock()
	claudeSessions++
	key := fmt.Sprintf("%s#%d", ctx.SessionID, claudeSessions)
	claudeSessionsMu.Unlock()
	s := &ClaudeSession{id: key, sink: ctx.Sink, launch: ctx.Launch}
	claudeHelper.mu.Lock()
	claudeHelper.sessions[key] = s
	claudeHelper.mu.Unlock()
	context := map[string]any{"cwd": ctx.Cwd, "projectPath": ctx.ProjectPath, "sessionId": ctx.SessionID,
		"resume": ctx.Resume, "instructions": ctx.Instructions}
	if ctx.Mode != "" {
		context["mode"] = ctx.Mode
	}
	raw, err := claudeHelper.call(map[string]any{"op": "start", "session": key, "binary": binary,
		"version": BinaryVersion(binary), "context": context})
	if err != nil {
		claudeHelper.mu.Lock()
		delete(claudeHelper.sessions, key)
		claudeHelper.mu.Unlock()
		return nil, err
	}
	var started struct {
		Capabilities map[string]any `json:"capabilities"`
		ModeMidTurn  bool           `json:"modeMidTurn"`
	}
	_ = json.Unmarshal(raw, &started)
	s.caps, s.modeMidTurn = started.Capabilities, started.ModeMidTurn
	return s, nil
}

func init() { Register(claudeDriver{}) }
