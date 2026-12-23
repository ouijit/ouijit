package board

import (
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/paths"
	"github.com/ouijit/ouijit/ouid-go/internal/store"
	"github.com/ouijit/ouijit/ouid-go/internal/systemtrash"
)

const trashRetentionDays = 30

type TrashedChat struct {
	ID          string `json:"id"`
	Title       string `json:"title"`
	ProjectPath string `json:"projectPath,omitempty"`
	TrashedAt   string `json:"trashedAt"`
	Messages    int    `json:"messages"`
}

// Chats is what the trash asks of the chats slice; it sets these.
var Chats = struct {
	Stop         func(project string, n int)
	DeleteOnTask func(project string, n int)
	Trashed      func() []TrashedChat
	Purge        func(id string) error
}{
	Stop:         func(string, int) {},
	DeleteOnTask: func(project string, n int) {},
	Trashed:      func() []TrashedChat { return []TrashedChat{} },
	Purge:        func(string) error { return nil },
}

// trashRef holds what a trashed task's work was on: its uncommitted changes,
// else its branch's tip, so its commits stay reachable if the branch goes.
func trashRef(n int) string { return "refs/ouijit/trash/T-" + strconv.Itoa(n) }

func branchExists(project, branch string) bool {
	return gitOK(project, "rev-parse", "--verify", "--quiet", "refs/heads/"+branch)
}

func defaultDiffBase(project, mergeTarget string) string {
	b := readWorktreeSettings(project).Base
	if b != "" && (mergeTarget == "" || branchNamedBy(project, b) == mergeTarget) {
		return b
	}
	return mergeTarget
}

func unmergedCommits(project, branch, mergeTarget string) (int, string) {
	base := defaultDiffBase(project, mergeTarget)
	if base == "" {
		base = "HEAD"
	}
	out, _ := gitTrim(project, "rev-list", "--count", base+"..refs/heads/"+branch)
	n, _ := strconv.Atoi(out)
	return n, base
}

func resolveWorktree(project string, t *Task) string {
	if t.WorktreePath != "" && exists(t.WorktreePath) {
		return t.WorktreePath
	}
	if t.Branch == "" {
		return ""
	}
	for _, w := range listWorktrees(project) {
		if w.Branch == t.Branch {
			return w.Path
		}
	}
	return ""
}

func uncommittedFiles(worktree string) int {
	out, _ := gitTrim(worktree, "status", "--porcelain", "--untracked-files=all")
	if out == "" {
		return 0
	}
	return len(strings.Split(out, "\n"))
}

type trashRisk struct {
	Branch            string `json:"branch,omitempty"`
	Base              string `json:"base,omitempty"`
	UnmergedCommits   int    `json:"unmergedCommits"`
	UncommittedFiles  int    `json:"uncommittedFiles"`
	DescriptionLength int    `json:"descriptionLength"`
}

func taskTrashRisk(project string, n int) *trashRisk {
	t := GetTask(project, n)
	if t == nil {
		return nil
	}
	risk := &trashRisk{DescriptionLength: len([]rune(strings.TrimSpace(t.Prompt)))}
	if t.Branch != "" && branchExists(project, t.Branch) {
		risk.Branch = t.Branch
		risk.UnmergedCommits, risk.Base = unmergedCommits(project, t.Branch, t.MergeTarget)
	}
	if w := resolveWorktree(project, t); w != "" {
		risk.UncommittedFiles = uncommittedFiles(w)
	}
	return risk
}

func gitDirOf(project string) string {
	dotGit := filepath.Join(project, ".git")
	if info, err := os.Stat(dotGit); err == nil && info.IsDir() {
		return dotGit
	}
	out, _ := gitTrim(project, "rev-parse", "--path-format=absolute", "--git-common-dir")
	return out
}

// commitUncommitted is a commit of everything `git add -A` would take in the
// worktree, on its HEAD, built in a throwaway index so the worktree's own is untouched.
func commitUncommitted(project, worktree string, n int) (string, error) {
	gitDir := gitDirOf(project)
	if gitDir == "" {
		return "", fmt.Errorf("%s has no git directory", project)
	}
	head, ok := gitTrim(worktree, "rev-parse", "HEAD")
	if !ok {
		return "", fmt.Errorf("%s has no HEAD", worktree)
	}
	scratch, err := os.MkdirTemp("", "ouijit-trash-")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(scratch)
	env := []string{
		"GIT_INDEX_FILE=" + filepath.Join(scratch, "index"),
		"GIT_AUTHOR_NAME=Ouijit", "GIT_AUTHOR_EMAIL=trash@ouijit.local",
		"GIT_COMMITTER_NAME=Ouijit", "GIT_COMMITTER_EMAIL=trash@ouijit.local",
	}
	run := func(args ...string) (string, error) {
		out, err := gitEnv(project, env, append([]string{"--git-dir=" + gitDir, "--work-tree=" + worktree}, args...)...)
		return strings.TrimSpace(out), err
	}
	if _, err := run("read-tree", head); err != nil {
		return "", err
	}
	if _, err := run("add", "-A"); err != nil {
		return "", err
	}
	tree, err := run("write-tree")
	if err != nil {
		return "", err
	}
	return run("commit-tree", tree, "-p", head, "-m", fmt.Sprintf("Uncommitted changes of T-%d when it was trashed", n))
}

type trashResult struct {
	Success          bool   `json:"success"`
	Error            string `json:"error,omitempty"`
	Trashed          bool   `json:"trashed,omitempty"`
	TaskNumber       int    `json:"taskNumber,omitempty"`
	Branch           string `json:"branch,omitempty"`
	BranchKept       bool   `json:"branchKept,omitempty"`
	UnmergedCommits  *int   `json:"unmergedCommits,omitempty"`
	UncommittedFiles *int   `json:"uncommittedFiles,omitempty"`
	WorktreeTrashed  string `json:"worktreeTrashed,omitempty"`
	Restore          string `json:"restore,omitempty"`
}

// trashTask keeps a task's row, description, attachments and chats and
// leaves its branch, but removes its worktree once its uncommitted changes
// are saved as a commit.
func trashTask(project string, n int) trashResult {
	t := GetTask(project, n)
	if t == nil {
		return trashResult{Error: "Task not found"}
	}
	result := trashResult{Success: true, Trashed: true, TaskNumber: n, Restore: fmt.Sprintf("ouijit task restore %d", n)}
	hasBranch := t.Branch != "" && branchExists(project, t.Branch)
	if hasBranch {
		unmerged, _ := unmergedCommits(project, t.Branch, t.MergeTarget)
		result.Branch, result.BranchKept, result.UnmergedCommits = t.Branch, true, &unmerged
	}
	worktree := resolveWorktree(project, t)
	changes := ""
	if worktree != "" {
		files := uncommittedFiles(worktree)
		result.UncommittedFiles = &files
		if files > 0 {
			var err error
			if changes, err = commitUncommitted(project, worktree, n); err != nil {
				log.Error("could not save uncommitted changes", "taskNumber", n, "error", err.Error())
				return trashResult{Error: "Could not save the worktree's uncommitted changes: " + err.Error()}
			}
		}
	}
	pinned := changes
	if pinned == "" && hasBranch {
		pinned = "refs/heads/" + t.Branch
	}
	if pinned != "" {
		if _, err := git(project, "update-ref", trashRef(n), pinned); err != nil {
			return trashResult{Error: err.Error()}
		}
	}
	Chats.Stop(project, n)
	if worktree != "" {
		log.Info("trashing task worktree", "taskNumber", n, "worktreePath", worktree)
		if err := systemtrash.Move(worktree); err != nil {
			return trashResult{Error: "Failed to move worktree to trash: " + err.Error()}
		}
		_, _ = git(project, "worktree", "prune")
		result.WorktreeTrashed = worktree
	}
	_, _ = store.DB().Exec(`UPDATE tasks SET parent_task_number = NULL, merge_target = NULL WHERE project_path = ? AND parent_task_number = ?`, project, n)
	markTrashed(project, n, changes)
	return result
}

func markTrashed(project string, n int, changes string) {
	at := now()
	tx, err := store.DB().Begin()
	if err != nil {
		return
	}
	defer tx.Rollback()
	_, _ = tx.Exec(`UPDATE tasks SET trashed_at = ?, trashed_changes = ? WHERE project_path = ? AND task_number = ?`, at, nullable(changes), project, n)
	_, _ = tx.Exec(`DELETE FROM chat_subscriptions WHERE chat_id IN
		(SELECT id FROM chat_sessions WHERE project_path = ? AND task_id = ? AND trashed_at IS NULL)`, project, n)
	_, _ = tx.Exec(`UPDATE chat_sessions SET trashed_at = ? WHERE project_path = ? AND task_id = ? AND trashed_at IS NULL`, at, project, n)
	_ = tx.Commit()
}

func markRestored(project string, n int) {
	r := anyRow(project, n)
	if r == nil {
		return
	}
	tx, err := store.DB().Begin()
	if err != nil {
		return
	}
	defer tx.Rollback()
	_, _ = tx.Exec(`UPDATE tasks SET trashed_at = NULL, trashed_changes = NULL,
		sort_order = (SELECT COALESCE(MAX(sort_order), -1) + 1 FROM tasks WHERE project_path = ? AND status = ? AND trashed_at IS NULL)
		WHERE id = ?`, project, r.Status, r.ID)
	_, _ = tx.Exec(`UPDATE chat_sessions SET trashed_at = NULL WHERE project_path = ? AND task_id = ?`, project, n)
	_ = tx.Commit()
}

func trashedRow(project string, n int) *row {
	if r := anyRow(project, n); r != nil && r.TrashedAt != "" {
		return r
	}
	return nil
}

type restoreResult struct {
	Success      bool   `json:"success"`
	Error        string `json:"error,omitempty"`
	WorktreePath string `json:"worktreePath,omitempty"`
	ChangesAt    string `json:"changesAt,omitempty"`
}

// restoreTask gives a task that had a worktree one again, from its branch,
// with the changes that were uncommitted put back.
func restoreTask(project string, n int) restoreResult {
	trashed := trashedRow(project, n)
	if trashed == nil {
		return restoreResult{Error: "No such task in the trash"}
	}
	ref := trashRef(n)
	pinned, _ := gitTrim(project, "rev-parse", "--verify", "--quiet", ref)
	if trashed.Branch != "" && !branchExists(project, trashed.Branch) && pinned != "" {
		tip := pinned
		if trashed.TrashedChanges != "" {
			tip += "^"
		}
		if _, err := git(project, "branch", trashed.Branch, tip); err != nil {
			return restoreResult{Error: err.Error()}
		}
	}
	markRestored(project, n)
	result := restoreResult{Success: true}
	if trashed.WorktreePath != "" && trashed.Branch != "" && branchExists(project, trashed.Branch) {
		recovered := recoverTaskWorktree(project, n)
		if !recovered.Success {
			log.Warn("restored without a worktree", "taskNumber", n, "error", recovered.Error)
		} else {
			result.WorktreePath = recovered.WorktreePath
			if trashed.TrashedChanges != "" && !applyChanges(recovered.WorktreePath, trashed.TrashedChanges) {
				result.ChangesAt = ref
			}
		}
	} else if trashed.TrashedChanges != "" {
		result.ChangesAt = ref
	}
	if result.ChangesAt == "" && pinned != "" {
		_, _ = git(project, "update-ref", "-d", ref)
	}
	return result
}

// applyChanges only onto the HEAD they were saved over: on any other they would undo whatever moved it.
func applyChanges(worktree, changes string) bool {
	head, _ := gitTrim(worktree, "rev-parse", "HEAD")
	parent, _ := gitTrim(worktree, "rev-parse", changes+"^")
	if head == "" || head != parent {
		return false
	}
	if _, err := git(worktree, "read-tree", "--reset", "-u", changes); err != nil {
		return false
	}
	_, _ = git(worktree, "reset", "-q")
	return true
}

type purgeResult struct {
	Success    bool   `json:"success"`
	Error      string `json:"error,omitempty"`
	BranchKept string `json:"branchKept,omitempty"`
}

// purgeTask deletes a trashed task for good; its branch goes too with
// deleteBranch, or when nothing on it is unmerged.
func purgeTask(project string, n int, deleteBranch bool) purgeResult {
	trashed := trashedRow(project, n)
	if trashed == nil {
		return purgeResult{Error: "No such task in the trash"}
	}
	kept := ""
	b := trashed.Branch
	if b != "" && taskByBranch(project, b) == nil && branchExists(project, b) {
		unmerged, _ := unmergedCommits(project, b, trashed.MergeTarget)
		if deleteBranch || unmerged == 0 {
			if !gitOK(project, "branch", "-D", b) {
				kept = b
			}
		} else {
			kept = b
		}
	}
	_, _ = git(project, "update-ref", "-d", trashRef(n))
	if w := trashed.WorktreePath; w != "" {
		_, _ = store.DB().Exec(`DELETE FROM diff_notes WHERE worktree_path = ?`, w)
		_, _ = store.DB().Exec(`DELETE FROM diff_folds WHERE worktree_path = ?`, w)
		prefix := "wt:" + w + ":"
		_, _ = store.DB().Exec(`DELETE FROM diff_lenses WHERE project_path = ? AND substr(subject_key, 1, ?) = ?`, project, len(prefix), prefix)
	}
	if _, err := store.DB().Exec(`DELETE FROM tasks WHERE project_path = ? AND task_number = ?`, project, n); err != nil {
		return purgeResult{Error: err.Error()}
	}
	Chats.DeleteOnTask(project, n)
	cleanupAttachments(project, attachmentPaths(trashed.Prompt))
	return purgeResult{Success: true, BranchKept: kept}
}

type trashedTask struct {
	ProjectPath string `json:"projectPath"`
	TaskNumber  int    `json:"taskNumber"`
	Name        string `json:"name"`
	Branch      string `json:"branch,omitempty"`
	TrashedAt   string `json:"trashedAt"`
}

func trashedTasks() []*row {
	return queryRows(`trashed_at IS NOT NULL ORDER BY trashed_at DESC`)
}

func listTrash(project string) map[string]any {
	tasks := []trashedTask{}
	for _, r := range trashedTasks() {
		if project == "" || r.ProjectPath == project {
			tasks = append(tasks, trashedTask{r.ProjectPath, r.TaskNumber, r.Name, r.Branch, r.TrashedAt})
		}
	}
	return map[string]any{"tasks": tasks, "chats": Chats.Trashed(), "retentionDays": trashRetentionDays}
}

// PurgeTrash deletes for good what has been in the trash past the retention
// period, or everything with all; a branch with unmerged commits only with all.
// Run unasked, it leaves alone a project in a folder macOS asks the user
// about before an app reads it.
func PurgeTrash(all bool) {
	due := func(trashedAt string) bool {
		at, err := time.Parse(time.RFC3339Nano, trashedAt)
		return all || (err == nil && time.Since(at) > trashRetentionDays*24*time.Hour)
	}
	for _, r := range trashedTasks() {
		if due(r.TrashedAt) && (all || !macProtected(r.ProjectPath)) {
			purgeTask(r.ProjectPath, r.TaskNumber, all)
		}
	}
	for _, chat := range Chats.Trashed() {
		if due(chat.TrashedAt) {
			if err := Chats.Purge(chat.ID); err != nil {
				log.Warn("could not purge a trashed conversation", "id", chat.ID, "error", err)
			}
		}
	}
}

func macProtected(target string) bool {
	if runtime.GOOS != "darwin" {
		return false
	}
	home := paths.Home()
	roots := []string{"/Volumes"}
	for _, dir := range []string{"Desktop", "Documents", "Downloads", "Library/Mobile Documents", "Library/CloudStorage"} {
		roots = append(roots, filepath.Join(home, dir))
	}
	abs, _ := filepath.Abs(target)
	for _, root := range roots {
		if within(root, abs) {
			return true
		}
	}
	return false
}
