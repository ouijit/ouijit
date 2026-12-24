package chats

import (
	"github.com/ouijit/ouijit/ouid-go/internal/store"
	"github.com/ouijit/ouijit/ouid-go/internal/terminals"
)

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
	for id, card := range terminals.CardStates() {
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
			terminals.ForgetCard(id)
			continue
		}
		out = append(out, map[string]any{"info": info, "live": false})
	}
	return out
}
