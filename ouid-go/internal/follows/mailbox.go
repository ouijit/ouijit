package follows

import (
	"encoding/json"
	"fmt"
	"strings"
	"sync"

	"github.com/ouijit/ouijit/ouid-go/internal/chats"
	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
	"github.com/ouijit/ouijit/ouid-go/internal/store"
)

const (
	maxHeld    = 50
	mailboxKey = "homeChat:mailbox"
)

// check is what has to still be so for a message to be worth delivering: a
// turn still over, a request still pending.
type check struct {
	Idle    string        `json:"idle,omitempty"`
	Request *requestCheck `json:"request,omitempty"`
}

type requestCheck struct {
	Session string `json:"session"`
	ID      string `json:"id"`
}

type held struct {
	Text  string         `json:"text"`
	Note  map[string]any `json:"note"`
	Check *check         `json:"check,omitempty"`
}

type box struct {
	Messages []*held `json:"messages"`
	Dropped  int     `json:"dropped"`
}

// What a conversation in a turn is told arrives in one message once it is
// free, so a burst costs one turn; one not running is started to take it. A
// message leaves only once it has been sent.
var mail = struct {
	sync.Mutex
	boxes   map[string]*box
	sending map[string]bool
}{boxes: map[string]*box{}, sending: map[string]bool{}}

func post(id, text string, note map[string]any, c *check) {
	mail.Lock()
	b := mail.boxes[id]
	if b == nil {
		b = &box{}
		mail.boxes[id] = b
	}
	b.Messages = append(b.Messages, &held{Text: text, Note: note, Check: c})
	log.Info("posted", "id", id, "note", note["text"])
	if over := len(b.Messages) - maxHeld; over > 0 {
		b.Messages = b.Messages[over:]
		b.Dropped += over
		log.Info("dropped, too many held", "id", id, "count", over)
	}
	saveL()
	mail.Unlock()
	deliver(id)
}

// deliver sends what is held for id, if it can take it now.
func deliver(id string) {
	mail.Lock()
	b := mail.boxes[id]
	if b == nil || mail.sending[id] {
		mail.Unlock()
		return
	}
	if chats.RoleOf(id) == "" {
		delete(mail.boxes, id)
		saveL()
		mail.Unlock()
		log.Info("dropped, conversation gone", "id", id, "count", len(b.Messages))
		return
	}
	kept := b.Messages[:0:0]
	for _, m := range b.Messages {
		if m.Check != nil && !isCurrent(m.Check) {
			log.Info("dropped, no longer so", "id", id, "note", m.Note["text"])
			continue
		}
		kept = append(kept, m)
	}
	if len(kept) != len(b.Messages) {
		b.Messages = kept
		saveL()
	}
	if len(b.Messages) == 0 && b.Dropped == 0 {
		delete(mail.boxes, id)
		saveL()
		mail.Unlock()
		return
	}
	if !ready(id) {
		mail.Unlock()
		log.Info("held until free", "id", id)
		wake(id)
		return
	}
	sent := append([]*held{}, b.Messages...)
	dropped := b.Dropped
	mail.sending[id] = true
	mail.Unlock()

	notes := make([]any, len(sent))
	for i, m := range sent {
		notes[i] = m.Note
	}
	_, err := chats.Prompt(id, chats.PromptInput{Text: letter(sent, dropped), Wake: true, Notes: notes,
		Quiet: chats.Follower(sessionSubject(id)) != ""}, "auto")

	mail.Lock()
	delete(mail.sending, id)
	if err != nil {
		mail.Unlock()
		log.Info("not delivered, kept", "id", id, "count", len(sent), "error", err.Error())
		wake(id)
		return
	}
	gone := map[*held]bool{}
	for _, m := range sent {
		gone[m] = true
	}
	rest := b.Messages[:0:0]
	for _, m := range b.Messages {
		if !gone[m] {
			rest = append(rest, m)
		}
	}
	b.Messages = rest
	b.Dropped -= dropped
	if len(b.Messages) == 0 && b.Dropped == 0 && mail.boxes[id] == b {
		delete(mail.boxes, id)
	}
	saveL()
	mail.Unlock()
	log.Info("delivered", "id", id, "count", len(sent))
	deliver(id)
}

func letter(messages []*held, dropped int) string {
	if len(messages) == 1 && dropped == 0 {
		return "Ouijit: " + messages[0].Text
	}
	lines := make([]string, len(messages))
	for i, m := range messages {
		lines[i] = "- " + m.Text
	}
	earlier := ""
	if dropped > 0 {
		earlier = fmt.Sprintf("\n- and %d earlier, no longer kept", dropped)
	}
	return "Ouijit: while you were busy or away:\n" + strings.Join(lines, "\n") + earlier
}

func saveL() {
	raw, _ := json.Marshal(mail.boxes)
	_ = store.SetGlobalSetting(mailboxKey, string(raw))
}

func restoreMailbox() {
	saved, ok := store.GlobalSetting(mailboxKey)
	if !ok || saved == "" {
		return
	}
	var boxes map[string]*box
	if err := json.Unmarshal([]byte(saved), &boxes); err != nil {
		log.Warn("held messages not restored", "error", err.Error())
		return
	}
	mail.Lock()
	for id, b := range boxes {
		if b == nil || (len(b.Messages) == 0 && b.Dropped == 0) {
			continue
		}
		mail.boxes[id] = b
		log.Info("restored", "id", id, "count", len(b.Messages))
	}
	ids := make([]string, 0, len(mail.boxes))
	for id := range mail.boxes {
		ids = append(ids, id)
	}
	mail.Unlock()
	for _, id := range ids {
		go deliver(id)
	}
}

func status(id string) string {
	if snap := chats.GetSnapshot(id); snap != nil {
		return snap.Info.Status()
	}
	return ""
}

func busy(status string) bool { return status == "running" || status == "awaiting" }

func ended(status string) bool { return status == "exited" || status == "error" }

func isCurrent(c *check) bool {
	if c.Idle != "" {
		return !busy(status(c.Idle))
	}
	if c.Request != nil {
		snap := chats.GetSnapshot(c.Request.Session)
		if snap == nil {
			return false
		}
		for _, n := range snap.Nodes {
			if n.Kind() == "request" && n.Str("status") == "pending" && n.ID() == c.Request.ID {
				return true
			}
		}
	}
	return false
}

func ready(id string) bool { return chats.IsLive(id) && status(id) == "idle" }

// wake starts a conversation not ready, or starts it again if its agent died.
// A card's chat is started from its card, which the window holds; one whose
// card is closed takes what is held once reopened.
func wake(id string) {
	live := chats.IsLive(id)
	if chats.RoleOf(id) != "home" {
		if !live {
			ipc.Push("chat:wanted", id)
		}
		return
	}
	if live && !ended(status(id)) {
		return
	}
	go func() {
		if live {
			log.Info("restarting a conversation whose agent stopped", "id", id)
			chats.Stop(id)
		} else {
			log.Info("starting a conversation", "id", id)
		}
		chats.ResumeHomeChat(id)
	}()
}
