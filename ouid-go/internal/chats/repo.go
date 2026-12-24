// Package chats is ouid's chats: the host that runs each chat's agent, what a
// chat keeps in the database, and the calls and routes that reach them.
package chats

import (
	"database/sql"
	"encoding/json"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/chats/agent"
	"github.com/ouijit/ouijit/ouid-go/internal/store"
)

// Row is a chat_sessions row.
type Row struct {
	ID             string
	ProjectPath    string
	TaskID         *int64
	Cwd            string
	WorktreePath   *string
	Agent          string
	AgentSessionID *string
	Sandbox        *string
	Role           string
	Info           string
	Seq            int64
	CreatedAt      string
	UpdatedAt      string
	TrashedAt      *string
}

type nodeWrite struct {
	id       string
	position int
	body     string
}

const rowColumns = `id, project_path, task_id, cwd, worktree_path, agent, agent_session_id, sandbox, role, info, seq, created_at, updated_at, trashed_at`

func scanRow(scan func(...any) error) (*Row, error) {
	var r Row
	if err := scan(&r.ID, &r.ProjectPath, &r.TaskID, &r.Cwd, &r.WorktreePath, &r.Agent, &r.AgentSessionID, &r.Sandbox,
		&r.Role, &r.Info, &r.Seq, &r.CreatedAt, &r.UpdatedAt, &r.TrashedAt); err != nil {
		return nil, err
	}
	return &r, nil
}

func storedRow(id string) *Row {
	r, err := scanRow(store.DB().QueryRow(`SELECT `+rowColumns+` FROM chat_sessions WHERE id = ?`, id).Scan)
	if err != nil {
		return nil
	}
	return r
}

func queryRows(query string, args ...any) []*Row {
	rows, err := store.DB().Query(`SELECT `+rowColumns+` FROM chat_sessions WHERE `+query, args...)
	if err != nil {
		return nil
	}
	defer rows.Close()
	var out []*Row
	for rows.Next() {
		if r, err := scanRow(rows.Scan); err == nil {
			out = append(out, r)
		}
	}
	return out
}

func rowsForTask(projectPath string, taskID int64) []*Row {
	return queryRows(`project_path = ? AND task_id = ? AND trashed_at IS NULL ORDER BY updated_at DESC`, projectPath, taskID)
}

func cardChatRows(projectPath string) []*Row {
	return queryRows(`project_path = ? AND role = 'card' AND trashed_at IS NULL ORDER BY updated_at DESC`, projectPath)
}

func storedNodes(id string) []agent.Node {
	rows, err := store.DB().Query(`SELECT body FROM chat_nodes WHERE session_id = ? ORDER BY position`, id)
	if err != nil {
		return nil
	}
	defer rows.Close()
	var out []agent.Node
	for rows.Next() {
		var body string
		if rows.Scan(&body) != nil {
			continue
		}
		var n agent.Node
		if json.Unmarshal([]byte(body), &n) == nil {
			out = append(out, n)
		}
	}
	return out
}

// saveRow writes a session and its node changes in one transaction, so a
// crash leaves the transcript at a whole flush rather than half of one.
func saveRow(r *Row, upserts []nodeWrite, removed []string) error {
	tx, err := store.DB().Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.Exec(`INSERT INTO chat_sessions (id, project_path, task_id, cwd, worktree_path, agent, agent_session_id,
		  sandbox, role, info, seq, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET agent = excluded.agent, agent_session_id = excluded.agent_session_id,
		  sandbox = excluded.sandbox, info = excluded.info, seq = excluded.seq, updated_at = excluded.updated_at`,
		r.ID, r.ProjectPath, r.TaskID, r.Cwd, r.WorktreePath, r.Agent, r.AgentSessionID, r.Sandbox, r.Role, r.Info, r.Seq,
		r.CreatedAt, r.UpdatedAt); err != nil {
		return err
	}
	for _, n := range upserts {
		if _, err := tx.Exec(`INSERT INTO chat_nodes (session_id, node_id, position, body) VALUES (?, ?, ?, ?)
			ON CONFLICT(session_id, node_id) DO UPDATE SET position = excluded.position, body = excluded.body`,
			r.ID, n.id, n.position, n.body); err != nil {
			return err
		}
	}
	for _, id := range removed {
		if _, err := tx.Exec(`DELETE FROM chat_nodes WHERE session_id = ? AND node_id = ?`, r.ID, id); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func trashRow(id string) {
	tx, err := store.DB().Begin()
	if err != nil {
		return
	}
	defer tx.Rollback()
	_, _ = tx.Exec(`UPDATE chat_sessions SET trashed_at = ? WHERE id = ?`, isoNow(), id)
	_, _ = tx.Exec(`DELETE FROM chat_subscriptions WHERE chat_id = ?`, id)
	_ = tx.Commit()
}

func restoreRow(id string) {
	_, _ = store.DB().Exec(`UPDATE chat_sessions SET trashed_at = NULL WHERE id = ?`, id)
}

const imagesShown = `SELECT DISTINCT image.value FROM chat_nodes, json_each(chat_nodes.body, '$.images') AS image`

// deleteRow takes with it the image copies its chat kept, unless another chat shows the same image.
func deleteRow(id string) {
	tx, err := store.DB().Begin()
	if err != nil {
		return
	}
	defer tx.Rollback()
	kept := imageNames(tx, imagesShown+` WHERE chat_nodes.session_id = ?`, id)
	_, _ = tx.Exec(`DELETE FROM chat_subscriptions WHERE chat_id = ?`, id)
	_, _ = tx.Exec(`DELETE FROM chat_nodes WHERE session_id = ?`, id)
	_, _ = tx.Exec(`DELETE FROM chat_sessions WHERE id = ?`, id)
	var gone []string
	for _, name := range kept {
		if len(imageNames(tx, imagesShown+` WHERE image.value = ?`, name)) == 0 {
			gone = append(gone, name)
		}
	}
	if tx.Commit() == nil {
		discardKeptImages(gone)
	}
}

func imageNames(tx *sql.Tx, query string, arg string) []string {
	rows, err := tx.Query(query, arg)
	if err != nil {
		return nil
	}
	defer rows.Close()
	var names []string
	for rows.Next() {
		var name string
		if rows.Scan(&name) == nil {
			names = append(names, name)
		}
	}
	return names
}

// Follower is the chat that follows subject; a chat is never its own follower.
func Follower(subject string) string {
	var id string
	err := store.DB().QueryRow(`SELECT chat_id FROM chat_subscriptions WHERE subject = ? AND chat_id != subject`, subject).Scan(&id)
	if err == sql.ErrNoRows || err != nil {
		return ""
	}
	return id
}

func isoNow() string { return time.Now().UTC().Format("2006-01-02T15:04:05.000Z") }

func (r *Row) storedInfo() agent.Info {
	var info agent.Info
	_ = json.Unmarshal([]byte(r.Info), &info)
	if info == nil {
		info = agent.Info{}
	}
	info["role"] = r.Role
	info["agentSessionId"] = nullable(r.AgentSessionID)
	info["sandbox"] = r.sandbox()
	return info
}

func nullable(s *string) any {
	if s == nil {
		return nil
	}
	return *s
}

// sandbox is the row's SandboxSpec, or nil on the host.
func (r *Row) sandbox() any {
	if r.Sandbox == nil {
		return nil
	}
	var spec map[string]any
	if json.Unmarshal([]byte(*r.Sandbox), &spec) != nil || !isSandboxSpec(spec) {
		return nil
	}
	return spec
}

func isSandboxSpec(spec map[string]any) bool {
	provider, ok := spec["provider"].(string)
	return ok && provider != "" && provider != "none"
}
