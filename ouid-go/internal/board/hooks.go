package board

import (
	"crypto/rand"
	"database/sql"
	"fmt"
	"slices"

	"github.com/ouijit/ouijit/ouid-go/internal/store"
)

// Hook is a project's script hook, src/projectSettings.ts's ScriptHook.
type Hook struct {
	ID               string `json:"id"`
	Type             string `json:"type"`
	Name             string `json:"name"`
	Command          string `json:"command"`
	RestartIfRunning bool   `json:"restartIfRunning"`
	Description      string `json:"description,omitempty"`
	Sandbox          string `json:"sandbox,omitempty"`
}

var (
	hookTypes            = []string{"start", "continue", "run", "review", "done", "editor"}
	sandboxableHookTypes = []string{"start", "continue", "review", "done"}
	sandboxProviders     = []string{"none", "nono", "custom"}
)

func isSandboxProvider(v any) bool {
	s, ok := v.(string)
	return ok && slices.Contains(sandboxProviders, s)
}

func isActiveSandbox(provider string) bool { return provider != "" && provider != "none" }

// Hooks are a project's hooks by type.
func Hooks(project string) map[string]Hook {
	rows, err := store.DB().Query(`SELECT id, type, name, command, description, restart_if_running, sandbox
		FROM hooks WHERE project_path = ? ORDER BY type`, project)
	out := map[string]Hook{}
	if err != nil {
		return out
	}
	defer rows.Close()
	for rows.Next() {
		var h Hook
		var description, sandbox sql.NullString
		var restart int
		if rows.Scan(&h.ID, &h.Type, &h.Name, &h.Command, &description, &restart, &sandbox) != nil {
			continue
		}
		h.Description, h.RestartIfRunning = description.String, restart == 1
		if isSandboxProvider(sandbox.String) {
			h.Sandbox = sandbox.String
		}
		out[h.Type] = h
	}
	return out
}

// HookOf is a project's hook of one type, if it has one.
func HookOf(project, hookType string) (Hook, bool) {
	h, ok := Hooks(project)[hookType]
	return h, ok
}

type hookSaved struct {
	Success bool `json:"success"`
}

func saveHook(project string, body map[string]any) hookSaved {
	str := func(key string) string { s, _ := body[key].(string); return s }
	hookType := str("type")
	id := str("id")
	if id == "" {
		id = uuid()
	}
	var sandbox any
	if slices.Contains(sandboxableHookTypes, hookType) && isSandboxProvider(body["sandbox"]) {
		sandbox = body["sandbox"]
	}
	restart, _ := body["restartIfRunning"].(bool)
	if err := ensureProject(project); err != nil {
		return hookSaved{}
	}
	_, err := store.DB().Exec(`INSERT INTO hooks (id, project_path, type, name, command, description, restart_if_running, sandbox)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(project_path, type) DO UPDATE SET id = excluded.id, name = excluded.name, command = excluded.command,
			description = excluded.description, restart_if_running = excluded.restart_if_running, sandbox = excluded.sandbox`,
		id, project, hookType, str("name"), str("command"), nullable(str("description")), boolInt(restart), sandbox)
	if err != nil {
		log.Error("failed to save hook", "error", err.Error())
		return hookSaved{}
	}
	return hookSaved{Success: true}
}

func deleteHook(project, hookType string) hookSaved {
	if _, err := store.DB().Exec(`DELETE FROM hooks WHERE project_path = ? AND type = ?`, project, hookType); err != nil {
		log.Error("failed to delete hook", "error", err.Error())
		return hookSaved{}
	}
	return hookSaved{Success: true}
}

func boolInt(b bool) int {
	if b {
		return 1
	}
	return 0
}

func uuid() string {
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:])
}
