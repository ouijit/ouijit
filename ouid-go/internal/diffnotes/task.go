package diffnotes

import (
	"database/sql"
	"errors"
	"os"
	"os/exec"
	"strings"

	"github.com/ouijit/ouijit/ouid-go/internal/store"
)

// taskWorktree is a live task's checkout: the recorded path while it exists,
// else whichever of git's worktrees has the task's branch out.
func taskWorktree(project string, number int) (string, bool, error) {
	var path, branch sql.NullString
	err := store.DB().QueryRow(`SELECT worktree_path, branch FROM tasks
		WHERE project_path = ? AND task_number = ? AND trashed_at IS NULL`, project, number).Scan(&path, &branch)
	if errors.Is(err, sql.ErrNoRows) {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	if !branch.Valid || branch.String == "" {
		return path.String, true, nil
	}
	if path.String != "" {
		if _, err := os.Stat(path.String); err == nil {
			return path.String, true, nil
		}
	}
	return worktreeOfBranch(project, branch.String), true, nil
}

func worktreeOfBranch(project, branch string) string {
	out, err := exec.Command("git", "-C", project, "worktree", "list", "--porcelain").Output()
	if err != nil {
		return ""
	}
	current := ""
	for _, line := range strings.Split(string(out), "\n") {
		if p, ok := strings.CutPrefix(line, "worktree "); ok {
			current = p
		}
		if b, ok := strings.CutPrefix(line, "branch "); ok && strings.TrimPrefix(b, "refs/heads/") == branch {
			return current
		}
	}
	return ""
}
