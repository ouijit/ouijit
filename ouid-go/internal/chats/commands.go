package chats

import (
	"errors"
	"fmt"
	"strings"

	"github.com/ouijit/ouijit/ouid-go/internal/chats/agent"
)

// withConversationCommands puts the commands Ouijit runs for every agent ahead of the agent's own.
func withConversationCommands(commands any, driver agent.Session) []any {
	list, _ := commands.([]any)
	has := func(name string) bool {
		for _, c := range list {
			if m, _ := c.(map[string]any); m["name"] == name {
				return true
			}
		}
		return false
	}
	_, clear := driver.(agent.Clearer)
	_, compact := driver.(agent.Compacter)
	_, model := driver.(agent.ModelSetter)
	_, effort := driver.(agent.EffortSetter)
	own := []struct {
		on  bool
		cmd map[string]any
	}{
		{clear, map[string]any{"name": "clear", "description": "Start a new conversation"}},
		{compact, map[string]any{"name": "compact", "description": "Summarize the conversation to free up context"}},
		{model, map[string]any{"name": "model", "description": "Switch model", "argumentHint": "<model>"}},
		{effort, map[string]any{"name": "effort", "description": "Set reasoning effort", "argumentHint": "<level>"}},
	}
	out := []any{}
	for _, o := range own {
		if o.on && !has(o.cmd["name"].(string)) {
			out = append(out, o.cmd)
		}
	}
	return append(out, list...)
}

func pickOption(options any, argument, name, what string) (string, error) {
	wanted := strings.ToLower(argument)
	if wanted == "" {
		return "", fmt.Errorf("Name a %s: /%s <%s>", what, name, what)
	}
	list, _ := options.([]any)
	for _, o := range list {
		m, _ := o.(map[string]any)
		id, _ := m["id"].(string)
		label, _ := m["label"].(string)
		if strings.ToLower(id) == wanted || strings.ToLower(label) == wanted {
			return id, nil
		}
	}
	return "", fmt.Errorf("No %s called %s", what, argument)
}

// runConversationCommand is false where the driver leaves the command to the agent.
func (h *Host) runConversationCommand(s *session, driver agent.Session, c *slashCommand, busy bool) (bool, error) {
	switch c.action {
	case "clear":
		cl, ok := driver.(agent.Clearer)
		if !ok {
			return false, nil
		}
		if busy {
			return true, errWaitTurn
		}
		return true, cl.Clear()
	case "compact":
		cp, ok := driver.(agent.Compacter)
		if !ok {
			return false, nil
		}
		return true, h.compact(s, cp, c.argument)
	case "model":
		if _, ok := driver.(agent.ModelSetter); !ok {
			return false, nil
		}
		h.mu.Lock()
		models := s.info["models"]
		h.mu.Unlock()
		id, err := pickOption(models, c.argument, c.name, "model")
		if err != nil {
			return true, err
		}
		return true, h.setModel(s, id)
	case "effort":
		if _, ok := driver.(agent.EffortSetter); !ok {
			return false, nil
		}
		h.mu.Lock()
		efforts := s.info["efforts"]
		h.mu.Unlock()
		id, err := pickOption(efforts, c.argument, c.name, "effort")
		if err != nil {
			return true, err
		}
		return true, h.setEffort(s, id)
	}
	return false, nil
}

func (h *Host) compact(s *session, c agent.Compacter, instructions string) error {
	h.mu.Lock()
	if s.info.Status() == "idle" {
		s.patchL(agent.Patch{"status": "running", "compacting": agent.Now()})
	}
	h.mu.Unlock()
	h.runTurn(s, func() error { return c.Compact(instructions) })
	return nil
}

func (h *Host) setModel(s *session, model string) error {
	driver, err := h.readyDriver(s)
	if err != nil {
		return err
	}
	ms, ok := driver.(agent.ModelSetter)
	if !ok {
		return errors.New("This agent cannot change models from chat")
	}
	if err := ms.SetModel(model); err != nil {
		return err
	}
	h.mu.Lock()
	s.patchL(agent.Patch{"model": model})
	h.mu.Unlock()
	return nil
}

func (h *Host) setEffort(s *session, effort string) error {
	driver, err := h.readyDriver(s)
	if err != nil {
		return err
	}
	es, ok := driver.(agent.EffortSetter)
	if !ok {
		return errors.New("This agent has no reasoning effort setting")
	}
	if err := es.SetEffort(effort); err != nil {
		return err
	}
	h.mu.Lock()
	s.patchL(agent.Patch{"effort": effort})
	h.mu.Unlock()
	return nil
}

func latitude(modes any, id string) (float64, bool) {
	list, _ := modes.([]any)
	for _, o := range list {
		m, _ := o.(map[string]any)
		if m["id"] == id {
			l, ok := m["latitude"].(float64)
			return l, ok
		}
	}
	return 0, false
}

// setMode: a looser mode applies at once where the agent takes one mid-turn; anything else waits for the turn to end.
func (h *Host) setMode(s *session, mode string) error {
	driver, err := h.readyDriver(s)
	if err != nil {
		return err
	}
	ms, ok := driver.(agent.ModeSetter)
	if !ok {
		return errors.New("This agent has no modes")
	}
	h.mu.Lock()
	from, okFrom := latitude(s.info["modes"], s.info.Str("mode"))
	to, okTo := latitude(s.info["modes"], mode)
	midTurn := false
	if mt, ok := driver.(agent.ModeMidTurner); ok {
		midTurn = mt.ModeMidTurn()
	}
	looser := midTurn && okFrom && okTo && to > from
	if s.busyL() && !looser {
		var pending any = mode
		if mode == s.info.Str("mode") {
			pending = nil
		}
		s.patchL(agent.Patch{"pendingMode": pending})
		h.mu.Unlock()
		return nil
	}
	h.mu.Unlock()
	if err := ms.SetMode(mode); err != nil {
		return err
	}
	h.mu.Lock()
	s.patchL(agent.Patch{"mode": mode, "pendingMode": nil})
	h.mu.Unlock()
	return nil
}

func (h *Host) rewind(s *session, userMessageID string) error {
	driver, err := h.readyDriver(s)
	if err != nil {
		return err
	}
	rw, ok := driver.(agent.Rewinder)
	if !ok {
		return errors.New("This agent cannot rewind")
	}
	h.mu.Lock()
	idle := s.info.Status() == "idle"
	h.mu.Unlock()
	if !idle {
		return errors.New("Wait for the turn to end before rewinding")
	}
	if err := rw.Rewind(userMessageID); err != nil {
		return err
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if i := s.nodeIndex(userMessageID); i != -1 {
		var ids []string
		for _, n := range s.nodes[i:] {
			ids = append(ids, n.ID())
		}
		s.removeL(ids)
	}
	return nil
}

func (h *Host) stopBackground(s *session, taskID string) error {
	driver, err := h.readyDriver(s)
	if err != nil {
		return err
	}
	bs, ok := driver.(agent.BackgroundStopper)
	if !ok {
		return errors.New("This agent cannot stop background work from chat")
	}
	return bs.StopBackground(taskID)
}

func (h *Host) backgroundOutput(s *session, taskID string) (any, error) {
	driver, err := h.readyDriver(s)
	if err != nil {
		return nil, err
	}
	br, ok := driver.(agent.BackgroundReader)
	if !ok {
		return nil, nil
	}
	return br.BackgroundOutput(taskID)
}
