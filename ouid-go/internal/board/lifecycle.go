package board

import (
	"os"
	"sync"

	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
)

// StatusChange is a task moving column, from whichever client moved it.
type StatusChange struct {
	ProjectPath string `json:"projectPath"`
	TaskNumber  int    `json:"taskNumber"`
	From        string `json:"from"`
	To          string `json:"to"`
}

var (
	statusMu        sync.RWMutex
	statusListeners []func(StatusChange)
)

// OnStatus hears every status write that changes a task's column.
func OnStatus(f func(StatusChange)) {
	statusMu.Lock()
	statusListeners = append(statusListeners, f)
	statusMu.Unlock()
}

func emitStatus(c StatusChange) {
	statusMu.RLock()
	ls := append([]func(StatusChange){}, statusListeners...)
	statusMu.RUnlock()
	for _, l := range ls {
		l(c)
	}
	ipc.Push("task:status", c)
}

// SetStatus moves a task to status, at the end of that column.
func SetStatus(project string, n int, status string) Result {
	if _, ok := statuses[status]; !ok {
		return failed("Invalid status: " + status)
	}
	r := liveRow(project, n)
	if r == nil {
		return failed("Task not found")
	}
	if err := writeStatus(project, n, status); err != nil {
		log.Error("setStatus failed", "taskNumber", n, "status", status, "error", err.Error())
		return failed(err.Error())
	}
	if r.Status != status {
		emitStatus(StatusChange{project, n, r.Status, status})
	}
	return Result{Success: true}
}

func reorderTask(project string, n int, status string, index int) Result {
	r := liveRow(project, n)
	if r == nil {
		return failed("Task not found")
	}
	if err := reorder(project, n, status, index); err != nil {
		return failed(err.Error())
	}
	if r.Status != status {
		emitStatus(StatusChange{project, n, r.Status, status})
	}
	return Result{Success: true}
}

// TasksWithWorkspaces are a project's tasks, each with where git has its branch checked out.
func TasksWithWorkspaces(project string) []Task {
	byBranch := map[string]string{}
	for _, w := range listWorktrees(project) {
		byBranch[w.Branch] = w.Path
	}
	tasks := ProjectTasks(project)
	for i, t := range tasks {
		if p := byBranch[t.Branch]; t.Branch != "" && p != "" {
			tasks[i].WorktreePath = p
		}
	}
	return tasks
}

// TaskWithWorkspace is a task with its worktree; only a stored path that is gone asks git.
func TaskWithWorkspace(project string, n int) *Task {
	t := GetTask(project, n)
	if t == nil {
		return nil
	}
	if t.Branch == "" || (t.WorktreePath != "" && exists(t.WorktreePath)) {
		return t
	}
	for _, w := range listWorktrees(project) {
		if w.Branch == t.Branch {
			t.WorktreePath = w.Path
		}
	}
	return t
}

func exists(p string) bool {
	_, err := os.Stat(p)
	return err == nil
}

// beginTask makes a task's worktree and moves a to-do to in progress.
func beginTask(project string, n int, branch string) StartResult {
	task := GetTask(project, n)
	base := ""
	if task != nil && task.ParentTaskNumber != nil {
		if parent := GetTask(project, *task.ParentTaskNumber); parent != nil && parent.Branch != "" {
			base = parent.Branch
		} else {
			log.Warn("parent task or branch missing, falling back to HEAD", "taskNumber", n)
		}
	}
	result := startTask(project, n, branch, base)
	if !result.Success {
		return result
	}
	if task.Status == "todo" {
		if r := SetStatus(project, n, "in_progress"); !r.Success {
			log.Error("beginTask: failed to set status", "taskNumber", n, "error", r.Error)
		}
	}
	return result
}

func createFromTask(project string, parentNumber int, name string) StartResult {
	parent := GetTask(project, parentNumber)
	if parent == nil {
		return StartResult{Error: "Parent task not found"}
	}
	if parent.Branch == "" {
		return StartResult{Error: "Parent task has no branch"}
	}
	n, err := nextTaskNumber(project)
	if err != nil {
		return StartResult{Error: err.Error()}
	}
	task, err := createTask(project, n, orUntitled(name), newTask{Status: "todo", ParentTaskNumber: &parentNumber, MergeTarget: parent.Branch})
	if err != nil {
		return StartResult{Error: err.Error()}
	}
	return StartResult{Success: true, Task: task}
}

func createTodo(project, name, prompt string) StartResult {
	n, err := nextTaskNumber(project)
	if err != nil {
		return StartResult{Error: err.Error()}
	}
	task, err := createTask(project, n, orUntitled(name), newTask{Status: "todo", Prompt: prompt})
	if err != nil {
		return StartResult{Error: err.Error()}
	}
	return StartResult{Success: true, Task: task}
}

func orUntitled(name string) string {
	if name == "" {
		return "Untitled"
	}
	return name
}

func setParent(project string, n int, parent *int, mergeTarget string) Result {
	if liveRow(project, n) == nil {
		return failed("Task not found")
	}
	if parent != nil {
		if *parent == n {
			return failed("Task cannot be its own parent")
		}
		seen := map[int]bool{}
		for cur := parent; cur != nil; {
			if *cur == n {
				return failed("Cannot create a cycle")
			}
			if seen[*cur] {
				break
			}
			seen[*cur] = true
			r := liveRow(project, *cur)
			if r == nil {
				break
			}
			cur = r.ParentTaskNumber
		}
	}
	var p any
	if parent != nil {
		p = *parent
	}
	update(project, n, "parent_task_number", p)
	update(project, n, "merge_target", nullable(mergeTarget))
	return Result{Success: true}
}
