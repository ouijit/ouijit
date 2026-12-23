package projects

import (
	"crypto/rand"
	"fmt"

	"github.com/ouijit/ouijit/ouid-go/internal/api"
	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
	"github.com/ouijit/ouijit/ouid-go/internal/store"
)

type Script struct {
	ID               string `json:"id"`
	Name             string `json:"name"`
	Command          string `json:"command"`
	SortOrder        int    `json:"sortOrder"`
	RestartIfRunning bool   `json:"restartIfRunning"`
}

func uuid() string {
	var b [16]byte
	_, _ = rand.Read(b[:])
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:])
}

func Scripts(project string) ([]Script, error) {
	rs, err := store.DB().Query(`SELECT id, name, command, sort_order, restart_if_running FROM scripts WHERE project_path = ? ORDER BY sort_order`, project)
	if err != nil {
		return nil, err
	}
	defer rs.Close()
	out := []Script{}
	for rs.Next() {
		var s Script
		if err := rs.Scan(&s.ID, &s.Name, &s.Command, &s.SortOrder, &s.RestartIfRunning); err != nil {
			return nil, err
		}
		out = append(out, s)
	}
	return out, rs.Err()
}

// ensureRegistered adds a project that a per-project write names before anything registered it.
func ensureRegistered(project string) error {
	if Registered(project) {
		return nil
	}
	return register(project)
}

type scriptInput struct {
	ID               string `json:"id"`
	Name             string `json:"name"`
	Command          string `json:"command"`
	RestartIfRunning bool   `json:"restartIfRunning"`
}

func saveScript(project string, in scriptInput) map[string]any {
	failed := map[string]any{"success": false}
	if ensureRegistered(project) != nil {
		return failed
	}
	id := in.ID
	if id == "" {
		id = uuid()
	}
	restart := 0
	if in.RestartIfRunning {
		restart = 1
	}
	_, err := store.DB().Exec(`INSERT INTO scripts (id, project_path, name, command, sort_order, restart_if_running)
		VALUES (?, ?, ?, ?, (SELECT COALESCE(MAX(sort_order), -1) + 1 FROM scripts WHERE project_path = ?), ?)
		ON CONFLICT(id) DO UPDATE SET name = excluded.name, command = excluded.command, restart_if_running = excluded.restart_if_running`,
		id, project, in.Name, in.Command, project, restart)
	if err != nil {
		return failed
	}
	var s Script
	if err := store.DB().QueryRow(`SELECT id, name, command, sort_order, restart_if_running FROM scripts WHERE id = ?`, id).
		Scan(&s.ID, &s.Name, &s.Command, &s.SortOrder, &s.RestartIfRunning); err != nil {
		return failed
	}
	return map[string]any{"success": true, "script": s}
}

func deleteScript(project, id string) map[string]any {
	_, err := store.DB().Exec(`DELETE FROM scripts WHERE id = ? AND project_path = ?`, id, project)
	return success(err)
}

func reorderScripts(project string, ids []string) map[string]any {
	tx, err := store.DB().Begin()
	if err != nil {
		return success(err)
	}
	for i, id := range ids {
		if _, err := tx.Exec(`UPDATE scripts SET sort_order = ? WHERE id = ? AND project_path = ?`, i, id, project); err != nil {
			tx.Rollback()
			return success(err)
		}
	}
	return success(tx.Commit())
}

func hostOnly(r *api.Request) error {
	if r.Caller.Sandboxed {
		return api.Errorf(403, "Forbidden")
	}
	return nil
}

func init() {
	ipc.Handle("scripts:get-all", func(a ipc.Args) (any, error) { return Scripts(a.String(0)) })
	ipc.Handle("scripts:save", func(a ipc.Args) (any, error) {
		var in scriptInput
		_ = a.Bind(1, &in)
		return saveScript(a.String(0), in), nil
	})
	ipc.Handle("scripts:delete", func(a ipc.Args) (any, error) { return deleteScript(a.String(0), a.String(1)), nil })
	ipc.Handle("scripts:reorder", func(a ipc.Args) (any, error) {
		var ids []string
		_ = a.Bind(1, &ids)
		return reorderScripts(a.String(0), ids), nil
	})

	api.Handle("GET", "scripts", func(r *api.Request) (any, error) {
		project, err := r.Project()
		if err != nil {
			return nil, err
		}
		return Scripts(project)
	})
	api.Handle("PUT", "scripts/:id", func(r *api.Request) (any, error) {
		if err := hostOnly(r); err != nil {
			return nil, err
		}
		project, err := r.Project()
		if err != nil {
			return nil, err
		}
		var in scriptInput
		in.ID, _ = r.Str("id")
		in.Name, _ = r.Str("name")
		in.Command, _ = r.Str("command")
		in.RestartIfRunning, _ = r.Body["restartIfRunning"].(bool)
		return saveScript(project, in), nil
	}, api.Mutating())
	api.Handle("DELETE", "scripts/:id", func(r *api.Request) (any, error) {
		if err := hostOnly(r); err != nil {
			return nil, err
		}
		project, err := r.Project()
		if err != nil {
			return nil, err
		}
		return deleteScript(project, r.Params["id"]), nil
	}, api.Mutating())
}
