package chats

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/chats/agent"
	"github.com/ouijit/ouijit/ouid-go/internal/logx"
)

var log = logx.Scope("chat")

const (
	flushDelay   = 300 * time.Millisecond
	replayWindow = 4000
)

// Sequenced is a chat event with its sequence number, as a client applies it.
type Sequenced struct {
	Seq   int64          `json:"seq"`
	Event map[string]any `json:"event"`
}

type latch struct{ done chan struct{} }

func newLatch() *latch   { return &latch{done: make(chan struct{})} }
func (l *latch) finish() { close(l.done) }
func (l *latch) wait()   { <-l.done }

type unreadEntry struct {
	id        string
	turnEnded bool
}

type rowFields struct {
	id           string
	projectPath  string
	taskID       *int64
	cwd          string
	worktreePath *string
	agent        string
	sandbox      any
}

// session is one chat the host runs. Every field is guarded by the host's lock.
type session struct {
	h               *Host
	info            agent.Info
	nodes           []agent.Node
	seq             int64
	driver          agent.Session
	asks            map[string]chan agent.Answer
	queued          []agent.Node
	queuedCommands  map[string]func() error
	unread          []unreadEntry
	relaunchPending bool
	launchWatch     chan struct{}
	retryLaunch     func()
	recent          []Sequenced
	dirty           map[string]bool
	removed         map[string]bool
	flushTimer      *time.Timer
	createdAt       string
	row             rowFields
	processes       map[*agent.Process]bool
	starting        *latch
	stopping        *latch
	// abandoned: killAll ended it for good, and what its agent reports as it goes is not heard.
	abandoned    bool
	instructions string
	launchMode   string
	launchModel  string
	background   bool
}

func uuid() string {
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	h := hex.EncodeToString(b)
	return fmt.Sprintf("%s-%s-%s-%s-%s", h[0:8], h[8:12], h[12:16], h[16:20], h[20:32])
}

func (s *session) id() string { return s.info.Str("id") }

func (s *session) busyL() bool {
	st := s.info.Status()
	return st == "running" || st == "awaiting"
}

func (s *session) unreadIndex(id string) int {
	for i, u := range s.unread {
		if u.id == id {
			return i
		}
	}
	return -1
}

func (s *session) queuedIndex(id string) int {
	for i, q := range s.queued {
		if q.ID() == id {
			return i
		}
	}
	return -1
}

func (s *session) nodeIndex(id string) int {
	for i, n := range s.nodes {
		if n.ID() == id {
			return i
		}
	}
	return -1
}

// emitL applies an event, numbers it, keeps it for clients catching up, and broadcasts it.
func (s *session) emitL(event map[string]any) {
	if s.abandoned {
		return
	}
	appended := false
	if event["type"] == "node" {
		n := s.withKeptImagesL(event["node"].(agent.Node))
		event["node"] = n
		appended = !s.waitingL(n.ID()) && s.nodeIndex(n.ID()) == -1
	}
	s.applyL(event)
	s.seq++
	sequenced := Sequenced{Seq: s.seq, Event: event}
	s.recent = append(s.recent, sequenced)
	if len(s.recent) > replayWindow {
		s.recent = s.recent[len(s.recent)-replayWindow:]
	}
	s.trackL(event)
	s.h.broadcast(s.id(), sequenced)
	if appended && (len(s.unread) > 0 || len(s.queued) > 0) {
		s.keepWaitingLastL()
	}
}

func (s *session) withKeptImagesL(n agent.Node) agent.Node {
	if n.Kind() != "assistant_message" || n.Str("status") == "running" || n["images"] != nil {
		return n
	}
	if i := s.nodeIndex(n.ID()); i != -1 && s.nodes[i]["images"] != nil {
		return n.With(map[string]any{"images": s.nodes[i]["images"]})
	}
	if images := keepImages(n.Str("text")); images != nil {
		return n.With(map[string]any{"images": images})
	}
	return n
}

func (s *session) nodeL(n agent.Node) { s.emitL(map[string]any{"type": "node", "node": n}) }
func (s *session) patchL(p agent.Patch) {
	if s.abandoned {
		return
	}
	s.noteEndingL(p)
	s.emitL(map[string]any{"type": "session", "patch": p})
}
func (s *session) removeL(ids []string) { s.emitL(map[string]any{"type": "remove", "ids": ids}) }

func (s *session) applyL(event map[string]any) {
	switch event["type"] {
	case "node":
		n := event["node"].(agent.Node)
		if i := s.nodeIndex(n.ID()); i == -1 {
			s.nodes = append(s.nodes, n)
		} else {
			s.nodes[i] = n
		}
	case "append":
		id, field, delta := event["id"].(string), event["field"].(string), event["delta"].(string)
		i := s.nodeIndex(id)
		if i == -1 {
			return
		}
		current, ok := s.nodes[i][field].(string)
		if !ok {
			return
		}
		s.nodes[i] = s.nodes[i].With(map[string]any{field: current + delta})
	case "remove":
		gone := map[string]bool{}
		for _, id := range event["ids"].([]string) {
			gone[id] = true
		}
		var kept []agent.Node
		for _, n := range s.nodes {
			if !gone[n.ID()] {
				kept = append(kept, n)
			}
		}
		s.nodes = kept
	case "session":
		s.info = s.info.Apply(event["patch"].(agent.Patch))
	}
}

func (s *session) waitingL(id string) bool { return s.unreadIndex(id) != -1 || s.queuedIndex(id) != -1 }

// keepWaitingLastL keeps unread messages after whatever the agent writes before reading them.
func (s *session) keepWaitingLastL() {
	var ids []string
	for _, u := range s.unread {
		ids = append(ids, u.id)
	}
	for _, q := range s.queued {
		ids = append(ids, q.ID())
	}
	var moved []agent.Node
	for _, id := range ids {
		if i := s.nodeIndex(id); i != -1 {
			moved = append(moved, s.nodes[i])
		}
	}
	s.removeL(ids)
	for _, n := range moved {
		s.nodeL(n)
	}
}

// readL: the agent has read a message sent mid-turn; it stays where it is, and what follows answers it.
func (s *session) readL(id string) {
	i := s.unreadIndex(id)
	if i == -1 {
		return
	}
	turnEnded := s.unread[i].turnEnded
	s.unread = append(s.unread[:i], s.unread[i+1:]...)
	ni := s.nodeIndex(id)
	if ni == -1 || s.nodes[ni].Kind() != "user_message" {
		return
	}
	n := s.nodes[ni]
	delivery := n.Str("delivery")
	if turnEnded || delivery == "queued" {
		delivery = "prompt"
	}
	s.nodeL(n.With(map[string]any{"delivery": delivery, "unread": agent.Unset}))
}

func (s *session) forgetUnreadL(id string) {
	if i := s.unreadIndex(id); i != -1 {
		s.unread = append(s.unread[:i], s.unread[i+1:]...)
	}
	if ni := s.nodeIndex(id); ni != -1 && s.nodes[ni].Kind() == "user_message" && s.nodes[ni].Bool("unread") {
		s.nodeL(s.nodes[ni].With(map[string]any{"unread": agent.Unset}))
	}
}

func (s *session) sinceL(seq int64) []Sequenced {
	if seq >= s.seq {
		return []Sequenced{}
	}
	if len(s.recent) == 0 || s.recent[0].Seq > seq+1 {
		return nil
	}
	out := []Sequenced{}
	for _, e := range s.recent {
		if e.Seq > seq {
			out = append(out, e)
		}
	}
	return out
}

// Snapshot is a chat as a client takes it: apply only events after Seq.
type Snapshot struct {
	Info  agent.Info   `json:"info"`
	Nodes []agent.Node `json:"nodes"`
	Seq   int64        `json:"seq"`
}

func (s *session) snapshotL() *Snapshot {
	return &Snapshot{Info: s.info.Apply(nil), Nodes: append([]agent.Node{}, s.nodes...), Seq: s.seq}
}

func (s *session) answerL(requestID string, answer agent.Answer, byChat bool) bool {
	ch, ok := s.asks[requestID]
	i := s.nodeIndex(requestID)
	if !ok || i == -1 || s.nodes[i].Kind() != "request" {
		return false
	}
	delete(s.asks, requestID)
	status := "answered"
	if answer.Kind == "cancel" {
		status = "cancelled"
	}
	fields := map[string]any{"status": status, "answer": answer}
	if byChat {
		fields["byChat"] = true
	}
	s.nodeL(s.nodes[i].With(fields))
	if len(s.asks) == 0 && s.info.Status() == "awaiting" {
		s.patchL(agent.Patch{"status": "running"})
	}
	ch <- answer
	return true
}

func (s *session) cancelAsksL() {
	for id := range s.asks {
		s.answerL(id, agent.Cancel, false)
	}
}

func (s *session) trackL(event map[string]any) {
	switch event["type"] {
	case "node":
		id := event["node"].(agent.Node).ID()
		s.dirty[id] = true
		delete(s.removed, id)
	case "append":
		s.dirty[event["id"].(string)] = true
	case "remove":
		for _, id := range event["ids"].([]string) {
			delete(s.dirty, id)
			s.removed[id] = true
		}
	}
	if s.flushTimer == nil {
		s.flushTimer = time.AfterFunc(flushDelay, func() {
			s.h.mu.Lock()
			defer s.h.mu.Unlock()
			s.flushL()
		})
	}
}

// persistedInfo is what survives a restart: the conversation's settings, not the live process state.
func persistedInfo(info agent.Info) agent.Info {
	status := "exited"
	if info.Status() == "error" {
		status = "error"
	}
	patch := agent.Patch{"status": status, "mcp": agent.Unset, "retrying": agent.Unset}
	if status != "error" {
		patch["statusDetail"] = agent.Unset
	}
	return info.Apply(patch)
}

func (s *session) flushL() {
	if s.flushTimer != nil {
		s.flushTimer.Stop()
	}
	s.flushTimer = nil
	positions := map[string]int{}
	for i, n := range s.nodes {
		positions[n.ID()] = i
	}
	var upserts []nodeWrite
	written := map[string]bool{}
	first := -1
	for id := range s.dirty {
		pos, ok := positions[id]
		if !ok {
			continue
		}
		body, _ := json.Marshal(s.nodes[pos])
		upserts = append(upserts, nodeWrite{id, pos, string(body)})
		written[id] = true
		if first == -1 || pos < first {
			first = pos
		}
	}
	if len(s.removed) > 0 {
		first = 0
	}
	if first != -1 {
		for i := first; i < len(s.nodes); i++ {
			if !written[s.nodes[i].ID()] {
				body, _ := json.Marshal(s.nodes[i])
				upserts = append(upserts, nodeWrite{s.nodes[i].ID(), i, string(body)})
			}
		}
	}
	var removed []string
	for id := range s.removed {
		removed = append(removed, id)
	}
	info, _ := json.Marshal(persistedInfo(s.info))
	row := &Row{
		ID: s.row.id, ProjectPath: s.row.projectPath, TaskID: s.row.taskID, Cwd: s.row.cwd, WorktreePath: s.row.worktreePath,
		Agent: s.row.agent, Role: s.info.Str("role"), Info: string(info), Seq: s.seq, CreatedAt: s.createdAt, UpdatedAt: isoNow(),
	}
	if id, ok := s.info["agentSessionId"].(string); ok {
		row.AgentSessionID = &id
	}
	if s.row.sandbox != nil {
		b, _ := json.Marshal(s.row.sandbox)
		sandbox := string(b)
		row.Sandbox = &sandbox
	}
	if err := saveRow(row, upserts, removed); err != nil {
		log.Error("failed to persist chat session", "id", s.id(), "error", err.Error())
		return
	}
	s.dirty = map[string]bool{}
	s.removed = map[string]bool{}
}

// settled are nodes still running once their agent is gone: nothing will
// report them finished. A subagent whose launching call completed is done.
func settled(nodes []agent.Node) []agent.Node {
	byID := map[string]agent.Node{}
	for _, n := range nodes {
		byID[n.ID()] = n
	}
	var out []agent.Node
	for _, n := range nodes {
		status, ok := n["status"].(string)
		if n.Kind() == "request" || !ok || (status != "running" && status != "pending") {
			continue
		}
		parent := byID[n.Str("parentId")]
		done := n.Kind() == "subagent" && parent != nil && parent.Kind() == "tool_call" && parent.Str("status") == "completed"
		next := "interrupted"
		if done {
			next = "completed"
		}
		out = append(out, n.With(map[string]any{"status": next}))
	}
	return out
}
