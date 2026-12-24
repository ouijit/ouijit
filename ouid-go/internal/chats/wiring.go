package chats

import (
	"strings"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/board"
	"github.com/ouijit/ouijit/ouid-go/internal/projects"
	"github.com/ouijit/ouijit/ouid-go/internal/sessions"
	"github.com/ouijit/ouijit/ouid-go/internal/store"
	"github.com/ouijit/ouijit/ouid-go/internal/terminals"
)

const chatClose = 8 * time.Second

// end stops a chat, and kills it if its agent will not go in time.
func end(id string) {
	done := make(chan struct{})
	go func() {
		Stop(id)
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(chatClose):
	}
	if IsLive(id) {
		Kill(id)
	}
}

func chatsOnTask(project string, n int) []string {
	var out []string
	for _, info := range List() {
		if t := infoTaskID(info); info.Str("projectPath") == project && t != nil && *t == int64(n) {
			out = append(out, info.Str("id"))
		}
	}
	return out
}

const untitledChat = "New chat"

func trashedChats() []board.TrashedChat {
	out := []board.TrashedChat{}
	for _, row := range queryRows(`task_id IS NULL AND trashed_at IS NOT NULL ORDER BY trashed_at DESC`) {
		label := row.storedInfo().Str("label")
		project := row.Role == "card" && row.TaskID == nil
		title := untitledChat
		if label != "" && label != untitledChat {
			title = label
		} else if project {
			if asked, ok := firstAsked(storedNodes(row.ID)); ok {
				title = asked
			}
		}
		var messages int
		_ = store.DB().QueryRow(`SELECT COUNT(*) FROM chat_nodes WHERE session_id = ? AND json_extract(body, '$.kind') = 'user_message'`, row.ID).Scan(&messages)
		item := board.TrashedChat{ID: row.ID, Title: title, TrashedAt: *row.TrashedAt, Messages: messages}
		if project {
			item.ProjectPath = row.ProjectPath
		}
		out = append(out, item)
	}
	return out
}

func init() {
	board.IsHomeChat = func(id string) bool { return RoleOf(id) == "home" }
	board.ChatsOnTask = chatsOnTask
	board.Chats.Stop = func(project string, n int) {
		for _, id := range chatsOnTask(project, n) {
			end(id)
		}
		for _, row := range rowsForTask(project, int64(n)) {
			trashRow(row.ID)
		}
	}
	board.Chats.DeleteOnTask = func(project string, n int) {
		for _, row := range queryRows(`project_path = ? AND task_id = ?`, project, n) {
			deleteRow(row.ID)
		}
	}
	board.Chats.Trashed = trashedChats
	board.Chats.Purge = purgeChat
	sessions.ProvideEnd("chat", end)
	terminals.OnLabel(func(id, label string) {
		if RoleOf(id) != "" {
			SetLabel(id, label)
		}
	})
	projects.OnRemoved(func(path string) {
		for _, info := range List() {
			p := info.Str("projectPath")
			if info.Str("role") == "card" && info.Status() != "exited" && (p == path || strings.HasPrefix(p, path+"/")) {
				end(info.Str("id"))
			}
		}
	})
}
