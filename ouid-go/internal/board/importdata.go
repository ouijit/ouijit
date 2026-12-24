package board

import (
	"database/sql"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"

	"github.com/ouijit/ouijit/ouid-go/internal/core"
	"github.com/ouijit/ouijit/ouid-go/internal/paths"
	"github.com/ouijit/ouijit/ouid-go/internal/store"
)

func init() {
	core.BeforeListen = append(core.BeforeListen, importAll, func() { go PurgeTrash(false) })
}

type oldTask struct {
	TaskNumber   int    `json:"taskNumber"`
	Branch       string `json:"branch"`
	Name         string `json:"name"`
	Status       string `json:"status"`
	CreatedAt    string `json:"createdAt"`
	ClosedAt     string `json:"closedAt"`
	WorktreePath string `json:"worktreePath"`
	MergeTarget  string `json:"mergeTarget"`
	Prompt       string `json:"prompt"`
	Order        *int   `json:"order"`
	ReadyToShip  bool   `json:"readyToShip"`
}

type oldProject struct {
	NextTaskNumber int       `json:"nextTaskNumber"`
	Tasks          []oldTask `json:"tasks"`
}

type oldHook struct {
	ID          string `json:"id"`
	Command     string `json:"command"`
	Name        string `json:"name"`
	Description string `json:"description"`
}

func readJSON(file string, v any) bool {
	raw, err := os.ReadFile(file)
	return err == nil && json.Unmarshal(raw, v) == nil
}

func migratedStatus(t oldTask) string {
	switch {
	case t.Status == "closed":
		return "done"
	case t.Status == "open" && t.ReadyToShip:
		return "in_review"
	case t.Status == "open":
		return "in_progress"
	}
	if _, ok := statuses[t.Status]; ok {
		return t.Status
	}
	return "in_progress"
}

// importAll brings in the JSON files releases before the database kept, once:
// the marker file it leaves says it has run.
func importAll() {
	marker := filepath.Join(paths.UserData(), "data-imported")
	if exists(marker) {
		return
	}
	var added struct {
		Projects []string `json:"projects"`
	}
	readJSON(filepath.Join(paths.Home(), "Ouijit", "added-projects.json"), &added)
	var tasks map[string]json.RawMessage
	readJSON(filepath.Join(paths.UserData(), "task-metadata.json"), &tasks)
	var settings map[string]struct {
		Hooks map[string]oldHook `json:"hooks"`
	}
	readJSON(filepath.Join(paths.UserData(), "project-settings.json"), &settings)

	tx, err := store.DB().Begin()
	if err != nil {
		log.Error("import failed", "error", err.Error())
		return
	}
	defer tx.Rollback()
	addProject := func(project string) {
		_, _ = tx.Exec(`INSERT OR IGNORE INTO projects (path, name, sort_order)
			VALUES (?, ?, (SELECT COALESCE(MAX(sort_order), -1) + 1 FROM projects))`, project, filepath.Base(project))
		_, _ = tx.Exec(`INSERT OR IGNORE INTO project_counters (project_path) VALUES (?)`, project)
	}
	for _, p := range added.Projects {
		addProject(p)
	}
	for project, raw := range tasks {
		var data oldProject
		if project == "__schemaVersion" || json.Unmarshal(raw, &data) != nil {
			continue
		}
		addProject(project)
		if data.NextTaskNumber > 1 {
			_, _ = tx.Exec(`UPDATE project_counters SET next_task_number = ? WHERE project_path = ?`, data.NextTaskNumber, project)
		}
		for _, t := range data.Tasks {
			importTask(tx, project, t)
		}
	}
	for project, s := range settings {
		addProject(project)
		for hookType, h := range s.Hooks {
			if hookType == "cleanup" {
				hookType = "done"
			}
			if !slices.Contains(hookTypes, hookType) || h.Command == "" {
				continue
			}
			if h.Name == "" {
				h.Name = hookType
			}
			if h.ID == "" {
				h.ID = uuid()
			}
			_, _ = tx.Exec(`INSERT INTO hooks (id, project_path, type, name, command, description, restart_if_running, sandbox)
				VALUES (?, ?, ?, ?, ?, ?, 0, NULL)
				ON CONFLICT(project_path, type) DO UPDATE SET id = excluded.id, name = excluded.name,
					command = excluded.command, description = excluded.description`,
				h.ID, project, hookType, h.Name, h.Command, nullable(h.Description))
		}
	}
	if err := tx.Commit(); err != nil {
		log.Error("import failed", "error", err.Error())
		return
	}
	_ = os.WriteFile(marker, []byte(now()), 0o644)
}

func importTask(tx *sql.Tx, project string, t oldTask) {
	status := migratedStatus(t)
	var maxOrder sql.NullInt64
	_ = tx.QueryRow(`SELECT MAX(sort_order) FROM tasks WHERE project_path = ? AND status = ?`, project, status).Scan(&maxOrder)
	order := 0
	if maxOrder.Valid {
		order = int(maxOrder.Int64) + 1
	}
	if t.Order != nil {
		order = *t.Order
	}
	createdAt := t.CreatedAt
	if createdAt == "" {
		createdAt = now()
	}
	_, err := tx.Exec(`INSERT INTO tasks (project_path, task_number, name, status, prompt, branch, worktree_path,
		merge_target, sort_order, created_at, closed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		project, t.TaskNumber, t.Name, status, nullable(t.Prompt), nullable(t.Branch), nullable(t.WorktreePath),
		nullable(t.MergeTarget), order, createdAt, nullable(t.ClosedAt))
	if err != nil {
		log.Warn("could not import a task", "taskNumber", t.TaskNumber, "error", err.Error())
		return
	}
	_, _ = tx.Exec(`UPDATE project_counters SET next_task_number = MAX(next_task_number, ? + 1) WHERE project_path = ?`, t.TaskNumber, project)
}
