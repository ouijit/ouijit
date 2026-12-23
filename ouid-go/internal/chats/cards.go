package chats

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/paths"
	"github.com/ouijit/ouijit/ouid-go/internal/store"
)

var (
	cardsMu   sync.Mutex
	cards     map[string]map[string]any
	cardsSave *time.Timer
)

func cardsFile() string { return filepath.Join(paths.OuidDir(), "cards.json") }

func loadCardsL() map[string]map[string]any {
	if cards != nil {
		return cards
	}
	cards = map[string]map[string]any{}
	if b, err := os.ReadFile(cardsFile()); err == nil {
		_ = json.Unmarshal(b, &cards)
	}
	return cards
}

func saveCardsL() {
	if cardsSave == nil {
		cardsSave = time.AfterFunc(500*time.Millisecond, flushCards)
	}
}

func flushCards() {
	cardsMu.Lock()
	defer cardsMu.Unlock()
	if cardsSave != nil {
		cardsSave.Stop()
	}
	cardsSave = nil
	if cards != nil {
		_ = os.WriteFile(cardsFile(), []byte(mustJSON(cards)), 0o600)
	}
}

func cardStates() map[string]map[string]any {
	cardsMu.Lock()
	defer cardsMu.Unlock()
	out := map[string]map[string]any{}
	for k, v := range loadCardsL() {
		out[k] = v
	}
	return out
}

func setCardState(id string, state map[string]any) {
	cardsMu.Lock()
	defer cardsMu.Unlock()
	all := loadCardsL()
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
	saveCardsL()
}

func forgetCard(id string) {
	cardsMu.Lock()
	defer cardsMu.Unlock()
	if _, ok := loadCardsL()[id]; ok {
		delete(cards, id)
		saveCardsL()
	}
}

// taskOpen is whether a project's task exists and is not done.
func taskOpen(projectPath string, taskNumber int64) bool {
	var status string
	err := store.DB().QueryRow(`SELECT status FROM tasks WHERE project_path = ? AND task_number = ? AND trashed_at IS NULL`, projectPath, taskNumber).Scan(&status)
	return err == nil && status != "done"
}

// listCards is every live card chat, and each stopped one with a card whose
// task is still open; a card left on a finished task is forgotten.
func listCards() []map[string]any {
	var ids []string
	for id, card := range cardStates() {
		if truthy(card["chat"]) {
			ids = append(ids, id)
		}
	}
	out := []map[string]any{}
	for _, info := range List() {
		if info.Str("role") == "card" {
			out = append(out, map[string]any{"info": info, "live": true})
		}
	}
	for _, id := range ids {
		if IsLive(id) {
			continue
		}
		row := storedRow(id)
		if row == nil {
			continue
		}
		info := row.storedInfo()
		if t := infoTaskID(info); t != nil && !taskOpen(info.Str("projectPath"), *t) {
			forgetCard(id)
			continue
		}
		out = append(out, map[string]any{"info": info, "live": false})
	}
	return out
}
