package board

import (
	"database/sql"
	"encoding/json"
	"errors"
	"path/filepath"
	"sort"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/store"
)

// Task is a task as clients see it: src/taskTypes.ts's TaskMetadata.
type Task struct {
	TaskNumber            int    `json:"taskNumber"`
	Name                  string `json:"name"`
	Status                string `json:"status"`
	CreatedAt             string `json:"createdAt"`
	Order                 int    `json:"order"`
	Branch                string `json:"branch,omitempty"`
	ClosedAt              string `json:"closedAt,omitempty"`
	WorktreePath          string `json:"worktreePath,omitempty"`
	MergeTarget           string `json:"mergeTarget,omitempty"`
	Prompt                string `json:"prompt,omitempty"`
	ParentTaskNumber      *int   `json:"parentTaskNumber,omitempty"`
	GithubPrNumber        *int   `json:"githubPrNumber,omitempty"`
	GithubIssueNumber     *int   `json:"githubIssueNumber,omitempty"`
	LinearIssueID         string `json:"linearIssueId,omitempty"`
	LinearIssueIdentifier string `json:"linearIssueIdentifier,omitempty"`
	SuggestedBranch       string `json:"suggestedBranch,omitempty"`
	Surface               string `json:"surface,omitempty"`
	CreatedByRun          string `json:"createdByRun,omitempty"`
	StartedByRun          string `json:"startedByRun,omitempty"`
}

type row struct {
	Task
	ID             int64
	ProjectPath    string
	TrashedAt      string
	TrashedChanges string
	ProtectedRefs  string
}

var statuses = map[string]int{"todo": 0, "in_progress": 1, "in_review": 2, "done": 3}

const columns = `id, project_path, task_number, name, status, prompt, branch, worktree_path, merge_target,
	sort_order, created_at, closed_at, parent_task_number, github_pr_number, github_issue_number,
	linear_issue_id, linear_issue_identifier, suggested_branch, surface, protected_refs, trashed_at,
	trashed_changes, created_by_run, started_by_run`

const live = `trashed_at IS NULL`

type scanner interface{ Scan(dest ...any) error }

func scanRow(s scanner) (*row, error) {
	var r row
	var prompt, branch, worktree, merge, closed, linearID, linearIdent, suggested, surface, refs, trashedAt, changes, createdBy, startedBy sql.NullString
	var parent, pr, issue sql.NullInt64
	err := s.Scan(&r.ID, &r.ProjectPath, &r.TaskNumber, &r.Name, &r.Status, &prompt, &branch, &worktree, &merge,
		&r.Order, &r.CreatedAt, &closed, &parent, &pr, &issue, &linearID, &linearIdent, &suggested, &surface,
		&refs, &trashedAt, &changes, &createdBy, &startedBy)
	if err != nil {
		return nil, err
	}
	r.Prompt, r.Branch, r.WorktreePath, r.MergeTarget = prompt.String, branch.String, worktree.String, merge.String
	r.ClosedAt, r.LinearIssueID, r.LinearIssueIdentifier = closed.String, linearID.String, linearIdent.String
	r.SuggestedBranch, r.Surface, r.ProtectedRefs = suggested.String, surface.String, refs.String
	r.TrashedAt, r.TrashedChanges = trashedAt.String, changes.String
	r.CreatedByRun, r.StartedByRun = createdBy.String, startedBy.String
	r.ParentTaskNumber, r.GithubPrNumber, r.GithubIssueNumber = intPtr(parent), intPtr(pr), intPtr(issue)
	return &r, nil
}

func intPtr(n sql.NullInt64) *int {
	if !n.Valid {
		return nil
	}
	v := int(n.Int64)
	return &v
}

func queryRow(query string, args ...any) *row {
	r, err := scanRow(store.DB().QueryRow(`SELECT `+columns+` FROM tasks WHERE `+query, args...))
	if err != nil {
		return nil
	}
	return r
}

func queryRows(query string, args ...any) []*row {
	rows, err := store.DB().Query(`SELECT `+columns+` FROM tasks WHERE `+query, args...)
	if err != nil {
		return nil
	}
	defer rows.Close()
	var out []*row
	for rows.Next() {
		if r, err := scanRow(rows); err == nil {
			out = append(out, r)
		}
	}
	return out
}

func GetTask(project string, n int) *Task {
	if r := liveRow(project, n); r != nil {
		return &r.Task
	}
	return nil
}

func liveRow(project string, n int) *row {
	return queryRow(`project_path = ? AND task_number = ? AND `+live, project, n)
}

func anyRow(project string, n int) *row {
	return queryRow(`project_path = ? AND task_number = ?`, project, n)
}

func taskByBranch(project, branch string) *row {
	return queryRow(`project_path = ? AND branch = ? AND `+live, project, branch)
}

// ProjectTasks are a project's live tasks by column, then place in it.
func ProjectTasks(project string) []Task {
	rows := queryRows(`project_path = ? AND `+live+` ORDER BY sort_order, id`, project)
	tasks := make([]Task, 0, len(rows))
	for _, r := range rows {
		tasks = append(tasks, r.Task)
	}
	sort.SliceStable(tasks, func(i, j int) bool {
		a, b := tasks[i], tasks[j]
		if statuses[a.Status] != statuses[b.Status] {
			return statuses[a.Status] < statuses[b.Status]
		}
		if a.Order != b.Order {
			return a.Order < b.Order
		}
		return a.CreatedAt < b.CreatedAt
	})
	return tasks
}

// TaskHoldingPath is the live task whose worktree is dir or holds it.
func TaskHoldingPath(dir string) (project, worktree string, ok bool) {
	r := queryRow(live+` AND (worktree_path = ? OR substr(?, 1, length(worktree_path) + 1) = worktree_path || '/')`, dir, dir)
	if r == nil || r.WorktreePath == "" {
		return "", "", false
	}
	return r.ProjectPath, r.WorktreePath, true
}

func now() string { return time.Now().UTC().Format("2006-01-02T15:04:05.000Z") }

func ensureProject(project string) error {
	tx, err := store.DB().Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.Exec(`INSERT OR IGNORE INTO projects (path, name, sort_order)
		VALUES (?, ?, (SELECT COALESCE(MAX(sort_order), -1) + 1 FROM projects))`, project, filepath.Base(project)); err != nil {
		return err
	}
	if _, err := tx.Exec(`INSERT OR IGNORE INTO project_counters (project_path) VALUES (?)`, project); err != nil {
		return err
	}
	return tx.Commit()
}

func nextTaskNumber(project string) (int, error) {
	if err := ensureProject(project); err != nil {
		return 0, err
	}
	var n int
	err := store.DB().QueryRow(`SELECT next_task_number FROM project_counters WHERE project_path = ?`, project).Scan(&n)
	if errors.Is(err, sql.ErrNoRows) {
		return 1, nil
	}
	return n, err
}

type newTask struct {
	Status           string
	Branch           string
	MergeTarget      string
	Prompt           string
	WorktreePath     string
	ParentTaskNumber *int
}

func nullable(s string) any {
	if s == "" {
		return nil
	}
	return s
}

// createTask returns the task already numbered n rather than replacing it.
func createTask(project string, n int, name string, o newTask) (*Task, error) {
	if err := ensureProject(project); err != nil {
		return nil, err
	}
	if r := anyRow(project, n); r != nil {
		return &r.Task, nil
	}
	if o.Status == "" {
		o.Status = "in_progress"
	}
	tx, err := store.DB().Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	var maxOrder sql.NullInt64
	if err := tx.QueryRow(`SELECT MAX(sort_order) FROM tasks WHERE project_path = ? AND status = ?`, project, o.Status).Scan(&maxOrder); err != nil {
		return nil, err
	}
	order := 0
	if maxOrder.Valid {
		order = int(maxOrder.Int64) + 1
	}
	var parent any
	if o.ParentTaskNumber != nil {
		parent = *o.ParentTaskNumber
	}
	if _, err := tx.Exec(`INSERT INTO tasks (project_path, task_number, name, status, prompt, branch, worktree_path,
		merge_target, sort_order, created_at, parent_task_number) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		project, n, name, o.Status, nullable(o.Prompt), nullable(o.Branch), nullable(o.WorktreePath),
		nullable(o.MergeTarget), order, now(), parent); err != nil {
		return nil, err
	}
	if _, err := tx.Exec(`UPDATE project_counters SET next_task_number = MAX(next_task_number, ? + 1) WHERE project_path = ?`, n, project); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return GetTask(project, n), nil
}

func update(project string, n int, column string, value any) {
	_, _ = store.DB().Exec(`UPDATE tasks SET `+column+` = ? WHERE project_path = ? AND task_number = ?`, value, project, n)
}

// setField updates a live task's column; the result is the {success, error?} clients take.
func setField(project string, n int, column string, value any) Result {
	if liveRow(project, n) == nil {
		return failed("Task not found")
	}
	update(project, n, column, value)
	return Result{Success: true}
}

// Result is the {success, error?} most task calls answer with.
type Result struct {
	Success bool   `json:"success"`
	Error   string `json:"error,omitempty"`
}

func failed(msg string) Result { return Result{Error: msg} }

func renumberColumn(tx *sql.Tx, project, status string, except int) error {
	rows, err := tx.Query(`SELECT id FROM tasks WHERE project_path = ? AND status = ? AND task_number != ? ORDER BY sort_order, id`, project, status, except)
	if err != nil {
		return err
	}
	var ids []int64
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return err
		}
		ids = append(ids, id)
	}
	rows.Close()
	for i, id := range ids {
		if _, err := tx.Exec(`UPDATE tasks SET sort_order = ? WHERE id = ?`, i, id); err != nil {
			return err
		}
	}
	return nil
}

func writeStatus(project string, n int, status string) error {
	r := liveRow(project, n)
	if r == nil {
		return nil
	}
	var closed any
	if status == "done" {
		closed = now()
	}
	tx, err := store.DB().Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if r.Status == status {
		if _, err := tx.Exec(`UPDATE tasks SET status = ?, closed_at = ? WHERE id = ?`, status, closed, r.ID); err != nil {
			return err
		}
		return tx.Commit()
	}
	var maxOrder sql.NullInt64
	if err := tx.QueryRow(`SELECT MAX(sort_order) FROM tasks WHERE project_path = ? AND status = ? AND task_number != ?`, project, status, n).Scan(&maxOrder); err != nil {
		return err
	}
	order := 0
	if maxOrder.Valid {
		order = int(maxOrder.Int64) + 1
	}
	if _, err := tx.Exec(`UPDATE tasks SET status = ?, closed_at = ?, sort_order = ? WHERE id = ?`, status, closed, order, r.ID); err != nil {
		return err
	}
	if err := renumberColumn(tx, project, r.Status, n); err != nil {
		return err
	}
	return tx.Commit()
}

func reorder(project string, n int, status string, index int) error {
	r := liveRow(project, n)
	if r == nil {
		return nil
	}
	closed := any(nullable(r.ClosedAt))
	if status == "done" {
		closed = now()
	} else if r.Status == "done" {
		closed = nil
	}
	tx, err := store.DB().Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	rows, err := tx.Query(`SELECT id FROM tasks WHERE project_path = ? AND status = ? AND task_number != ? ORDER BY sort_order, id`, project, status, n)
	if err != nil {
		return err
	}
	var ids []int64
	for rows.Next() {
		var id int64
		_ = rows.Scan(&id)
		ids = append(ids, id)
	}
	rows.Close()
	index = max(0, min(index, len(ids)))
	ids = append(ids[:index], append([]int64{r.ID}, ids[index:]...)...)
	for i, id := range ids {
		if _, err := tx.Exec(`UPDATE tasks SET sort_order = ? WHERE id = ?`, i, id); err != nil {
			return err
		}
	}
	if _, err := tx.Exec(`UPDATE tasks SET status = ?, closed_at = ? WHERE id = ?`, status, closed, r.ID); err != nil {
		return err
	}
	if r.Status != status {
		if err := renumberColumn(tx, project, r.Status, n); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func SetTaskRun(project string, n int, how, runID string) {
	column := "created_by_run"
	if how == "started" {
		column = "started_by_run"
	}
	update(project, n, column, runID)
}

// TaskOnBranch is the live task on branch, with the merge target refs recorded
// when it started; nil refs for a task started before they were recorded.
func TaskOnBranch(project, branch string) (*Task, map[string]string) {
	r := taskByBranch(project, branch)
	if r == nil {
		return nil, nil
	}
	var refs map[string]string
	if r.ProtectedRefs != "" {
		_ = json.Unmarshal([]byte(r.ProtectedRefs), &refs)
	}
	return &r.Task, refs
}
