package chats

import (
	"errors"
	"fmt"
	"regexp"
	"strings"

	"github.com/ouijit/ouijit/ouid-go/internal/chats/agent"
)

// PromptInput is a message to send to a chat.
type PromptInput struct {
	Text        string             `json:"text"`
	Attachments []agent.Attachment `json:"attachments"`
	Wake        bool               `json:"wake"`
	Notes       []any              `json:"notes"`
	From        string             `json:"from"`
	Quiet       bool               `json:"quiet"`
	Typed       bool               `json:"typed"`
}

func messageNode(in PromptInput) agent.Node {
	attachments := []any{}
	for _, a := range in.Attachments {
		attachments = append(attachments, map[string]any{"path": a.Path, "name": a.Name, "mimeType": a.MimeType})
	}
	n := agent.Node{"id": "user-" + uuid(), "kind": "user_message", "parentId": nil, "createdAt": agent.Now(),
		"text": in.Text, "attachments": attachments, "delivery": "prompt"}
	if in.Wake {
		n["wake"] = true
	}
	if len(in.Notes) > 0 {
		n["notes"] = in.Notes
	}
	if in.From != "" {
		n["from"] = in.From
	}
	if in.Quiet {
		n["quiet"] = true
	}
	return n
}

func userInput(n agent.Node) agent.UserInput {
	in := agent.UserInput{ID: n.ID(), Text: n.Str("text"), Attachments: []agent.Attachment{}}
	list, _ := n["attachments"].([]any)
	for _, a := range list {
		m, _ := a.(map[string]any)
		path, _ := m["path"].(string)
		name, _ := m["name"].(string)
		mime, _ := m["mimeType"].(string)
		in.Attachments = append(in.Attachments, agent.Attachment{Path: path, Name: name, MimeType: mime})
	}
	return in
}

func holdL(s *session, n agent.Node, held bool) {
	fields := map[string]any{"delivery": "queued"}
	if held {
		fields["held"] = true
	}
	q := n.With(fields)
	s.queued = append(s.queued, q)
	s.nodeL(q)
}

var terminalOnly = map[string][]string{
	"claude": {"login", "logout", "config", "doctor", "terminal-setup", "vim", "ide", "permissions", "status", "statusline",
		"memory", "resume", "export", "theme", "mcp", "agents", "hooks", "bug", "upgrade", "usage", "cost", "add-dir",
		"privacy-settings", "release-notes", "exit"},
	"codex":    {"login", "logout", "status", "approvals", "diff", "mention", "resume", "quit", "exit"},
	"pi":       {"login", "logout", "settings", "hotkeys", "resume", "session", "tree", "export", "share", "quit"},
	"opencode": {"themes", "editor", "sessions", "share", "unshare", "exit"},
}

var conversationActions = map[string]string{"clear": "clear", "new": "clear", "reset": "clear", "compact": "compact", "model": "model", "effort": "effort"}

var slashPattern = regexp.MustCompile(`^/([A-Za-z][\w:.-]*)(?:\s+([\s\S]*))?$`)

type slashCommand struct {
	kind     string
	action   string
	name     string
	argument string
}

func parseSlashCommand(text string, commands any, agentID string) *slashCommand {
	m := slashPattern.FindStringSubmatch(strings.TrimSpace(text))
	if m == nil {
		return nil
	}
	name := m[1]
	if action, ok := conversationActions[name]; ok {
		return &slashCommand{kind: "conversation", action: action, name: name, argument: strings.TrimSpace(m[2])}
	}
	list, _ := commands.([]any)
	for _, c := range list {
		if cm, _ := c.(map[string]any); cm["name"] == name {
			return &slashCommand{kind: "agent", name: name}
		}
	}
	for _, t := range terminalOnly[agentID] {
		if t == name {
			return &slashCommand{kind: "terminal", name: name}
		}
	}
	return nil
}

// Prompt sends a message. auto steers a running turn where the agent can,
// queues it where it cannot, and starts a turn when the agent is idle;
// interrupt stops the running turn and starts the next with it.
func Prompt(id string, in PromptInput, delivery string) (string, error) {
	h := host
	h.mu.Lock()
	s, err := h.requireL(id)
	h.mu.Unlock()
	if err != nil {
		return "", err
	}
	h.waitStarting(s)
	h.mu.Lock()
	if s.driver == nil && (truthy(s.info["agentLogin"]) || truthy(s.info["sandboxRefused"])) {
		n := messageNode(in).With(map[string]any{"held": true})
		s.queued = append(s.queued, n)
		s.nodeL(n)
		h.mu.Unlock()
		return n.ID(), nil
	}
	h.mu.Unlock()
	driver, err := h.readyDriver(s)
	if err != nil {
		return "", err
	}
	h.mu.Lock()
	busy := s.busyL()
	command := parseSlashCommand(in.Text, s.info["commands"], s.info.Str("agent"))
	h.mu.Unlock()
	if command != nil && command.kind == "terminal" {
		return "", fmt.Errorf("/%s runs in the agent's terminal", command.name)
	}
	if command != nil && command.kind == "conversation" {
		if c, ok := driver.(agent.Compacter); ok && command.action == "compact" && busy {
			h.mu.Lock()
			n := agent.Node{"id": "user-" + uuid(), "kind": "user_message", "parentId": nil, "createdAt": agent.Now(),
				"text": in.Text, "attachments": []any{}, "delivery": "queued"}
			holdL(s, n, false)
			argument := command.argument
			s.queuedCommands[n.ID()] = func() error { return h.compact(s, c, argument) }
			h.mu.Unlock()
			return n.ID(), nil
		}
		ran, err := h.runConversationCommand(s, driver, command, busy)
		if err != nil {
			return "", err
		}
		if ran {
			return "", nil
		}
	}
	if delivery == "interrupt" && busy {
		h.mu.Lock()
		n := messageNode(in)
		holdL(s, n, true)
		h.mu.Unlock()
		return n.ID(), h.interrupt(s)
	}
	if delivery == "interrupt" {
		delivery = "auto"
	}
	return h.deliver(s, driver, in, delivery)
}

func (h *Host) deliver(s *session, driver agent.Session, in PromptInput, delivery string) (string, error) {
	n := messageNode(in)
	ui := userInput(n)
	h.mu.Lock()
	busy := s.busyL()
	if !busy && len(s.queued) > 0 {
		holdL(s, n, true)
		h.mu.Unlock()
		h.drainQueue(s)
		return n.ID(), nil
	}
	if !busy {
		for len(s.unread) > 0 {
			s.forgetUnreadL(s.unread[0].id)
		}
		s.nodeL(n)
		s.patchL(agent.Patch{"status": "running", "quiet": in.Quiet})
		h.mu.Unlock()
		h.runTurn(s, func() error { return driver.Prompt(ui) })
		return n.ID(), nil
	}
	caps := driver.Capabilities()
	steer, queue := caps["steer"] == true, caps["queue"] == true
	wantsSteer := delivery == "steer" || (delivery == "auto" && steer)
	held := len(s.queued) > 0 || truthy(s.info["compacting"]) || (!(wantsSteer && steer) && !queue)
	switch {
	case held:
		holdL(s, n, true)
		h.mu.Unlock()
	case wantsSteer && steer:
		s.unread = append(s.unread, unreadEntry{id: n.ID()})
		s.nodeL(n.With(map[string]any{"delivery": "steer", "unread": true}))
		h.mu.Unlock()
		h.runTurn(s, func() error { return driver.Send(ui, "steer") })
	default:
		s.unread = append(s.unread, unreadEntry{id: n.ID()})
		s.nodeL(n.With(map[string]any{"delivery": "queued", "unread": true}))
		h.mu.Unlock()
		h.runTurn(s, func() error { return driver.Send(ui, "queue") })
	}
	return n.ID(), nil
}

// endTurn applies a mode picked during the turn first, so a queued message runs under it.
func (h *Host) endTurn(s *session) {
	h.mu.Lock()
	pending, _ := s.info["pendingMode"].(string)
	driver := s.driver
	h.mu.Unlock()
	if ms, ok := driver.(agent.ModeSetter); ok && pending != "" {
		err := ms.SetMode(pending)
		h.mu.Lock()
		if err != nil {
			log.Warn("mode did not apply", "id", s.row.id, "mode", pending, "error", err.Error())
			s.patchL(agent.Patch{"pendingMode": nil})
		} else {
			s.patchL(agent.Patch{"mode": pending, "pendingMode": nil})
		}
		h.mu.Unlock()
	}
	h.drainQueue(s)
}

var (
	queuesHeld bool
)

func holdQueues(held bool) {
	host.mu.Lock()
	queuesHeld = held
	var idle []*session
	if !held {
		for _, s := range host.sessions {
			if s.driver != nil && s.info.Status() == "idle" && len(s.queued) > 0 {
				idle = append(idle, s)
			}
		}
	}
	host.mu.Unlock()
	for _, s := range idle {
		go host.endTurn(s)
	}
}

func (h *Host) drainQueue(s *session) {
	h.mu.Lock()
	if queuesHeld || len(s.queued) == 0 || s.driver == nil {
		h.mu.Unlock()
		return
	}
	next := s.queued[0]
	s.queued = s.queued[1:]
	driver := s.driver
	if command, ok := s.queuedCommands[next.ID()]; ok {
		delete(s.queuedCommands, next.ID())
		s.removeL([]string{next.ID()})
		h.mu.Unlock()
		h.runTurn(s, command)
		return
	}
	handed := next.With(map[string]any{"delivery": "prompt", "createdAt": agent.Now()})
	s.nodeL(handed)
	s.patchL(agent.Patch{"status": "running", "quiet": next.Bool("quiet")})
	h.mu.Unlock()
	h.runTurn(s, func() error { return driver.Prompt(userInput(next)) })
	h.mu.Lock()
	if i := s.nodeIndex(handed.ID()); i != -1 {
		s.nodeL(s.nodes[i].With(map[string]any{"held": agent.Unset}))
	}
	h.mu.Unlock()
}

// runTurn ends the turn with a driver call's failure in the transcript rather than an error.
func (h *Host) runTurn(s *session, call func() error) {
	err := call()
	if err == nil {
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	s.nodeL(agent.Notice("notice-"+uuid(), "error", err.Error()))
	if s.busyL() {
		s.patchL(agent.Patch{"status": "idle", "compacting": nil})
	}
}

func (h *Host) interrupt(s *session) error {
	h.mu.Lock()
	if s.busyL() {
		s.patchL(agent.Patch{"stopping": true})
	}
	h.mu.Unlock()
	driver, err := h.readyDriver(s)
	if err == nil {
		h.mu.Lock()
		s.cancelAsksL()
		h.mu.Unlock()
		err = driver.Interrupt()
	}
	if err != nil {
		h.mu.Lock()
		if truthy(s.info["stopping"]) {
			s.patchL(agent.Patch{"stopping": false})
		}
		h.mu.Unlock()
	}
	return err
}

func Interrupt(id string) error {
	host.mu.Lock()
	s, err := host.requireL(id)
	host.mu.Unlock()
	if err != nil {
		return err
	}
	return host.interrupt(s)
}

var errWaitTurn = errors.New("Wait for the turn to end, or stop it, before clearing")
