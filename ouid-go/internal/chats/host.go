package chats

import (
	"errors"
	"fmt"
	"sync"
	"syscall"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/auth"
	"github.com/ouijit/ouijit/ouid-go/internal/chats/agent"
	"github.com/ouijit/ouijit/ouid-go/internal/cliapi/sandbox"
	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
	"github.com/ouijit/ouijit/ouid-go/internal/store"
)

// Listener hears every chat event, in order, off the host's lock.
type Listener func(sessionID string, event Sequenced)

type queuedEvent struct {
	id    string
	event Sequenced
}

// Host runs every chat's agent. One lock guards all of it; it is never held
// across a call into a driver, so a driver's sink calls can always take it.
type Host struct {
	mu        sync.Mutex
	sessions  map[string]*session
	openers   map[string]string
	probed    map[string]agent.Probe
	listeners []Listener
	events    []queuedEvent
	wake      *sync.Cond
	changed   chan struct{}
}

var host = newHost()

func newHost() *Host {
	h := &Host{sessions: map[string]*session{}, openers: map[string]string{}, probed: map[string]agent.Probe{}, changed: make(chan struct{})}
	h.wake = sync.NewCond(&sync.Mutex{})
	go h.dispatch()
	return h
}

// Subscribe adds a listener; its calls come off the host's lock, so it may call back into chats.
func Subscribe(l Listener) {
	host.mu.Lock()
	host.listeners = append(host.listeners, l)
	host.mu.Unlock()
}

func (h *Host) broadcast(id string, event Sequenced) {
	h.wake.L.Lock()
	h.events = append(h.events, queuedEvent{id, event})
	h.wake.L.Unlock()
	h.wake.Signal()
	close(h.changed)
	h.changed = make(chan struct{})
}

func (h *Host) dispatch() {
	for {
		h.wake.L.Lock()
		for len(h.events) == 0 {
			h.wake.Wait()
		}
		batch := h.events
		h.events = nil
		h.wake.L.Unlock()
		h.mu.Lock()
		listeners := append([]Listener{}, h.listeners...)
		h.mu.Unlock()
		for _, e := range batch {
			ipc.Push("chat:event", e.id, e.event)
			for _, l := range listeners {
				func() {
					defer func() { _ = recover() }()
					l(e.id, e.event)
				}()
			}
		}
	}
}

var ErrNotFound = errors.New("chat not found")

type notFound struct{ id string }

func (e notFound) Error() string        { return fmt.Sprintf("Chat session %s not found", e.id) }
func (e notFound) Is(target error) bool { return target == ErrNotFound }

func (h *Host) requireL(id string) (*session, error) {
	s := h.sessions[id]
	if s == nil {
		return nil, notFound{id}
	}
	return s, nil
}

// readyDriver waits for the session's launch and returns its driver.
func (h *Host) readyDriver(s *session) (agent.Session, error) {
	h.mu.Lock()
	l := s.starting
	h.mu.Unlock()
	if l != nil {
		l.wait()
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if s.driver == nil {
		detail := s.info.Str("statusDetail")
		if detail == "" {
			detail = "The agent is not running"
		}
		return nil, errors.New(detail)
	}
	return s.driver, nil
}

func (h *Host) waitStarting(s *session) {
	h.mu.Lock()
	l := s.starting
	h.mu.Unlock()
	if l != nil {
		l.wait()
	}
}

func IsLive(id string) bool {
	host.mu.Lock()
	defer host.mu.Unlock()
	return host.sessions[id] != nil
}

// List is every running chat's info.
func List() []agent.Info {
	host.mu.Lock()
	defer host.mu.Unlock()
	out := []agent.Info{}
	for _, s := range host.sessions {
		out = append(out, s.info.Apply(nil))
	}
	sortInfos(out)
	return out
}

// GetSnapshot is a live chat's snapshot, or a stored one's when it is not running; nil with neither.
func GetSnapshot(id string) *Snapshot {
	host.mu.Lock()
	if s := host.sessions[id]; s != nil {
		defer host.mu.Unlock()
		return s.snapshotL()
	}
	host.mu.Unlock()
	if row := storedRow(id); row != nil {
		return &Snapshot{Info: row.storedInfo(), Nodes: nonNil(storedNodes(id)), Seq: row.Seq}
	}
	return nil
}

func nonNil(nodes []agent.Node) []agent.Node {
	if nodes == nil {
		return []agent.Node{}
	}
	return nodes
}

// RoleOf reads a stopped chat's stored row, so a role outlives its process.
func RoleOf(id string) string {
	host.mu.Lock()
	if s := host.sessions[id]; s != nil {
		defer host.mu.Unlock()
		return s.info.Str("role")
	}
	host.mu.Unlock()
	if row := storedRow(id); row != nil {
		return row.Role
	}
	return ""
}

func since(id string, seq int64) []Sequenced {
	host.mu.Lock()
	defer host.mu.Unlock()
	if s := host.sessions[id]; s != nil {
		return s.sinceL(seq)
	}
	return nil
}

// waitFor is a long poll: the events after seq, waiting up to wait for the first.
func waitFor(id string, seq int64, wait time.Duration) []Sequenced {
	deadline := time.After(wait)
	for {
		host.mu.Lock()
		s := host.sessions[id]
		var ready []Sequenced
		if s != nil {
			ready = s.sinceL(seq)
		}
		changed := host.changed
		host.mu.Unlock()
		if ready == nil || len(ready) > 0 || wait <= 0 {
			return ready
		}
		select {
		case <-changed:
		case <-deadline:
			return since(id, seq)
		}
	}
}

// firstAskedL is the first message a person sent, or "" with none.
func firstAsked(nodes []agent.Node) (string, bool) {
	for _, n := range nodes {
		if n.Kind() == "user_message" && !n.Bool("wake") {
			return n.Str("text"), true
		}
	}
	return "", false
}

func unreadL(s *session) []map[string]any {
	out := []map[string]any{}
	for _, n := range s.nodes {
		if n.Kind() != "user_message" || !s.waitingL(n.ID()) {
			continue
		}
		delivery := "queued"
		if n.Str("delivery") == "steer" {
			delivery = "steer"
		}
		out = append(out, map[string]any{"id": n.ID(), "text": n.Str("text"), "delivery": delivery})
	}
	return out
}

func Unread(id string) []map[string]any {
	host.mu.Lock()
	defer host.mu.Unlock()
	if s := host.sessions[id]; s != nil {
		return unreadL(s)
	}
	return []map[string]any{}
}

// Answer answers a pending request; false when it was already answered, here or on another client.
func Answer(id, requestID string, answer agent.Answer, byChat bool) (bool, error) {
	host.mu.Lock()
	defer host.mu.Unlock()
	s, err := host.requireL(id)
	if err != nil {
		return false, err
	}
	return s.answerL(requestID, answer, byChat), nil
}

// Stop stops the agent and drops the session from memory, keeping its transcript.
func Stop(id string) {
	host.mu.Lock()
	s := host.sessions[id]
	if s == nil {
		host.mu.Unlock()
		return
	}
	if s.stopping == nil {
		s.stopping = newLatch()
		l := s.stopping
		go func() {
			host.shutDown(s)
			l.finish()
		}()
	}
	l := s.stopping
	host.mu.Unlock()
	l.wait()
}

func (h *Host) shutDown(s *session) {
	id := s.id()
	h.mu.Lock()
	if s.driver == nil {
		for p := range s.processes {
			p.Kill(syscall.SIGTERM)
		}
	}
	h.mu.Unlock()
	h.waitStarting(s)
	h.mu.Lock()
	stopLaunchWatchL(s)
	s.cancelAsksL()
	driver := s.driver
	s.driver = nil
	h.mu.Unlock()
	if driver != nil {
		if err := driver.Close(); err != nil {
			log.Warn("agent did not close cleanly", "id", id, "error", err.Error())
		}
	}
	h.mu.Lock()
	for _, n := range settled(s.nodes) {
		s.nodeL(n)
	}
	s.patchL(agent.Patch{"status": "exited"})
	s.flushL()
	delete(h.sessions, id)
	h.releaseChatProfileL(s)
	h.mu.Unlock()
	auth.Revoke(id)
}

// Kill is for a session whose agent would not close: its processes go by force, and it is dropped as exited.
func Kill(id string) {
	host.mu.Lock()
	s := host.sessions[id]
	if s == nil {
		host.mu.Unlock()
		return
	}
	for p := range s.processes {
		p.Kill(syscall.SIGKILL)
	}
	s.patchL(agent.Patch{"status": "exited"})
	s.flushL()
	delete(host.sessions, id)
	host.releaseChatProfileL(s)
	host.mu.Unlock()
	auth.Revoke(id)
}

// killAll ends every session for good as ouid goes: what their agents report as they go is not heard.
func killAll() {
	host.mu.Lock()
	host.listeners = nil
	for id, s := range host.sessions {
		s.flushL()
		s.abandoned = true
		for p := range s.processes {
			p.Kill(syscall.SIGTERM)
		}
		auth.Revoke(id)
	}
	ended := host.sessions
	host.sessions = map[string]*session{}
	for _, s := range ended {
		host.releaseChatProfileL(s)
	}
	host.mu.Unlock()
}

// Chat's nono profile is written under its folder's name, and each userData
// has its own folder, so the last session in Chat's sandbox to end removes it
// while it is still the stub Ouijit wrote.
func (h *Host) releaseChatProfileL(s *session) {
	spec := sandbox.FromMap(asMap(s.info["sandbox"]))
	if spec == nil || spec.Provider != "nono" || spec.Settings != HomeChatDir() {
		return
	}
	for _, other := range h.sessions {
		if o := sandbox.FromMap(asMap(other.info["sandbox"])); o != nil && o.Settings == spec.Settings {
			return
		}
	}
	sandbox.RemoveUntouchedProfile(spec.Settings)
}

func asMap(v any) map[string]any {
	m, _ := v.(map[string]any)
	return m
}

// SetLabel names a session, live or stored; false when there is none.
func SetLabel(id, label string) bool {
	host.mu.Lock()
	if s := host.sessions[id]; s != nil {
		s.patchL(agent.Patch{"label": label})
		host.mu.Unlock()
		return true
	}
	host.mu.Unlock()
	row := storedRow(id)
	if row == nil {
		return false
	}
	info := row.storedInfo().Apply(agent.Patch{"label": label})
	row.Info = mustJSON(info)
	_ = saveRow(row, nil, nil)
	return true
}

// PutNode adds one of Ouijit's own nodes to a conversation, or replaces it by id, running or not.
func PutNode(id string, n agent.Node) {
	host.mu.Lock()
	if s := host.sessions[id]; s != nil {
		s.nodeL(n)
		host.mu.Unlock()
		return
	}
	host.mu.Unlock()
	row := storedRow(id)
	if row == nil {
		return
	}
	nodes := storedNodes(id)
	at := len(nodes)
	for i, stored := range nodes {
		if stored.ID() == n.ID() {
			at = i
		}
	}
	_ = saveRow(row, []nodeWrite{{n.ID(), at, mustJSON(n)}}, nil)
}

// Context is where a live chat runs; ok is false for one not running.
func Context(id string) (projectPath string, taskID *int64, cwd string, ok bool) {
	host.mu.Lock()
	defer host.mu.Unlock()
	s := host.sessions[id]
	if s == nil {
		return "", nil, "", false
	}
	return s.info.Str("projectPath"), s.row.taskID, s.info.Str("cwd"), true
}

// OpenedBy says chat opened the chat or task under key; what it opens starts in its mode.
func OpenedBy(key, chat string) {
	host.mu.Lock()
	host.openers[key] = chat
	host.mu.Unlock()
}

// OpenerOf is the chat that opened a chat; on a task, the one that started it or follows it.
func OpenerOf(id, projectPath string, taskID *int64) string {
	host.mu.Lock()
	opener, ok := host.openers[id]
	if !ok && taskID != nil {
		opener, ok = host.openers[taskKey(projectPath, *taskID)]
	}
	host.mu.Unlock()
	if ok {
		return opener
	}
	if taskID == nil {
		return ""
	}
	return Follower(taskKey(projectPath, *taskID))
}

func taskKey(projectPath string, taskID int64) string {
	return fmt.Sprintf("%s#%d", projectPath, taskID)
}

func chatSetting(key string) string {
	v, _ := store.GlobalSetting(key)
	return v
}
