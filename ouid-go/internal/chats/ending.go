package chats

import "github.com/ouijit/ouijit/ouid-go/internal/chats/agent"

// Unsent is a message another session sent a chat that its agent had not read.
type Unsent struct {
	From string
	Text string
}

var (
	endedHooks []func(id string, info agent.Info, unread []Unsent)
	typedHooks []func(id, text string)
)

// OnEnded hears a chat's agent end, with the messages from other sessions it
// had not read: read as it ends, since the session goes right after.
func OnEnded(fn func(id string, info agent.Info, unread []Unsent)) {
	endedHooks = append(endedHooks, fn)
}

// OnTyped hears a message the user typed into a chat.
func OnTyped(fn func(id, text string)) { typedHooks = append(typedHooks, fn) }

func (s *session) noteEndingL(p agent.Patch) {
	status, _ := p["status"].(string)
	if (status != "exited" && status != "error") || ended(s.info) || len(endedHooks) == 0 {
		return
	}
	var unread []Unsent
	for _, n := range s.nodes {
		if n.Kind() == "user_message" && n.Str("from") != "" && s.waitingL(n.ID()) {
			unread = append(unread, Unsent{From: n.Str("from"), Text: n.Str("text")})
		}
	}
	id, info := s.id(), s.info.Apply(p)
	for _, fn := range endedHooks {
		go fn(id, info, unread)
	}
}

func notifyTyped(id, text string) {
	for _, fn := range typedHooks {
		go fn(id, text)
	}
}

// ReviseWakeNotes rewrites the notes on the news Chat's conversations were
// told; revise returns false to leave a note as it is.
func ReviseWakeNotes(revise func(note map[string]any) (map[string]any, bool)) {
	host.mu.Lock()
	defer host.mu.Unlock()
	for _, s := range host.sessions {
		if s.info.Str("role") != "home" {
			continue
		}
		for _, n := range append([]agent.Node{}, s.nodes...) {
			notes, _ := n["notes"].([]any)
			if n.Kind() != "user_message" || len(notes) == 0 {
				continue
			}
			revised := make([]any, len(notes))
			changed := false
			for i, note := range notes {
				revised[i] = note
				if m, ok := note.(map[string]any); ok {
					if r, did := revise(m); did {
						revised[i], changed = r, true
					}
				}
			}
			if changed {
				s.nodeL(n.With(map[string]any{"notes": revised}))
			}
		}
	}
}
