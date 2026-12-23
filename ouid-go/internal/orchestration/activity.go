package orchestration

import (
	"strconv"
	"sync"

	"github.com/ouijit/ouijit/ouid-go/internal/chats"
	"github.com/ouijit/ouijit/ouid-go/internal/chats/agent"
)

func itoa(n int) string { return strconv.Itoa(n) }

// Message is a message that landed in a chat. From is a session id, or the
// subject a wake was about: a task key, an automation key, or a chat's id.
type Message struct {
	ID   string `json:"id"`
	From string `json:"from"`
	To   string `json:"to"`
	At   int64  `json:"at"`
}

// activity is what a chat's events say that its info does not: its newest
// step, the subagents it has running, when it last did anything.
type activity struct {
	mu        sync.Mutex
	steps     map[string]string
	subagents map[string]map[string]Subagent
	activeAt  map[string]int64
	messages  map[string]bool
	prompted  map[string]bool
}

func newActivity() *activity {
	return &activity{steps: map[string]string{}, subagents: map[string]map[string]Subagent{}, activeAt: map[string]int64{},
		messages: map[string]bool{}, prompted: map[string]bool{}}
}

// learn takes in a running session's history, so nothing in it is taken for news.
func (a *activity) learn(id string, nodes []agent.Node) {
	for _, n := range nodes {
		a.see(id, n, nil)
	}
}

func (a *activity) step(id string) *string {
	a.mu.Lock()
	defer a.mu.Unlock()
	if s, ok := a.steps[id]; ok {
		return &s
	}
	return nil
}

func (a *activity) running(id string) []Subagent {
	a.mu.Lock()
	defer a.mu.Unlock()
	out := []Subagent{}
	for _, s := range a.subagents[id] {
		out = append(out, s)
	}
	return out
}

func (a *activity) lastActive(id string) *int64 {
	a.mu.Lock()
	defer a.mu.Unlock()
	if at, ok := a.activeAt[id]; ok {
		return &at
	}
	return nil
}

// hear is what one event changes: true when the Overview would draw differently.
func (a *activity) hear(id string, e chats.Sequenced, heard func(Message)) bool {
	switch e.Event["type"] {
	case "session":
		patch, _ := e.Event["patch"].(agent.Patch)
		_, status := patch["status"]
		_, background := patch["background"]
		_, label := patch["label"]
		return status || background || label
	case "node":
		n, _ := e.Event["node"].(agent.Node)
		return a.see(id, n, heard)
	}
	return false
}

func number(v any) int64 {
	switch n := v.(type) {
	case float64:
		return int64(n)
	case int64:
		return n
	case int:
		return int64(n)
	}
	return 0
}

func (a *activity) see(id string, n agent.Node, heard func(Message)) bool {
	a.mu.Lock()
	createdAt := number(n["createdAt"])
	if at, ok := a.activeAt[id]; !ok || createdAt > at {
		a.activeAt[id] = createdAt
	}
	switch n.Kind() {
	case "tool_call":
		defer a.mu.Unlock()
		if n["parentId"] != nil {
			return false
		}
		if old, ok := a.steps[id]; ok && old == n.Str("title") {
			return false
		}
		a.steps[id] = n.Str("title")
		return true
	case "subagent":
		defer a.mu.Unlock()
		mine := a.subagents[id]
		if mine == nil {
			mine = map[string]Subagent{}
			a.subagents[id] = mine
		}
		_, had := mine[n.ID()]
		if st := n.Str("status"); st == "running" || st == "pending" {
			var agentType *string
			if t := n.Str("agentType"); t != "" {
				agentType = &t
			}
			mine[n.ID()] = Subagent{ID: n.ID(), Title: n.Str("title"), AgentType: agentType, StartedAt: createdAt}
			return !had
		}
		delete(mine, n.ID())
		return had
	case "user_message":
	default:
		a.mu.Unlock()
		return false
	}
	if a.messages[n.ID()] {
		a.mu.Unlock()
		return false
	}
	a.messages[n.ID()] = true
	first := !a.prompted[id]
	a.prompted[id] = true
	a.mu.Unlock()
	if heard == nil {
		return false
	}
	for _, from := range senders(id, n, first) {
		heard(Message{ID: n.ID() + ":" + from, From: from, To: id, At: createdAt})
	}
	return false
}

// senders: the chat that sent a message, what a wake was about, or the chat that opened this one with it.
func senders(id string, n agent.Node, first bool) []string {
	if from := n.Str("from"); from != "" {
		return []string{from}
	}
	if n.Bool("wake") {
		var out []string
		seen := map[string]bool{}
		notes, _ := n["notes"].([]any)
		for _, note := range notes {
			m, _ := note.(map[string]any)
			if s, _ := m["subject"].(string); s != "" && !seen[s] {
				seen[s] = true
				out = append(out, s)
			}
		}
		return out
	}
	if !first {
		return nil
	}
	projectPath, taskID, _, ok := chats.Context(id)
	if !ok {
		return nil
	}
	if opener := chats.OpenerOf(id, projectPath, taskID); opener != "" && opener != id {
		return []string{opener}
	}
	return nil
}
