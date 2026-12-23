package terminals

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/paths"
)

// Each card's window state (src/ouid/cards.ts), in ouid/cards.json: its
// layout, when it was focused, and whether it is a chat's.
var (
	cardsMu   sync.Mutex
	cards     map[string]map[string]any
	cardTimer *time.Timer
)

func cardsFile() string { return filepath.Join(paths.OuidDir(), "cards.json") }

func loadCards() map[string]map[string]any {
	if cards != nil {
		return cards
	}
	cards = map[string]map[string]any{}
	if b, err := os.ReadFile(cardsFile()); err == nil {
		_ = json.Unmarshal(b, &cards)
	}
	return cards
}

func saveCardsSoon() {
	if cardTimer == nil {
		cardTimer = time.AfterFunc(500*time.Millisecond, FlushCards)
	}
}

func FlushCards() {
	cardsMu.Lock()
	defer cardsMu.Unlock()
	if cardTimer != nil {
		cardTimer.Stop()
		cardTimer = nil
	}
	if cards == nil {
		return
	}
	b, _ := json.Marshal(cards)
	_ = os.WriteFile(cardsFile(), b, 0o600)
}

// CardStates is every card's state, by session id.
func CardStates() map[string]map[string]any {
	cardsMu.Lock()
	defer cardsMu.Unlock()
	out := map[string]map[string]any{}
	for id, state := range loadCards() {
		out[id] = state
	}
	return out
}

func SetCardState(id string, state map[string]any) {
	cardsMu.Lock()
	defer cardsMu.Unlock()
	all := loadCards()
	if state == nil {
		delete(all, id)
	} else {
		merged := map[string]any{}
		for k, v := range all[id] {
			merged[k] = v
		}
		for k, v := range state {
			merged[k] = v
		}
		all[id] = merged
	}
	saveCardsSoon()
}

func ForgetCard(id string) {
	cardsMu.Lock()
	defer cardsMu.Unlock()
	all := loadCards()
	if _, ok := all[id]; !ok {
		return
	}
	delete(all, id)
	saveCardsSoon()
}
