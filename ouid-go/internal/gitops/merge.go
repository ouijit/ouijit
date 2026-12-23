package gitops

import (
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"

	"github.com/ouijit/ouijit/ouid-go/internal/board"
)

var (
	branchTimestamp = regexp.MustCompile(`-\d{10,}$`)
	branchRefPrefix = regexp.MustCompile(`^refs/(heads|remotes)/`)
)

func mergeWorktreeBranch(project, branch, message, target string) outcome {
	if target == "" {
		target = mainBranch(project)
	}
	_, recorded := board.TaskOnBranch(project, branch)
	if moved := refsMovedOutsideGit(project, recorded); len(moved) > 0 {
		names := make([]string, len(moved))
		for i, ref := range moved {
			names[i] = branchRefPrefix.ReplaceAllString(ref, "")
		}
		pronoun := "it"
		if len(moved) > 1 {
			pronoun = "them"
		}
		return failed(strings.Join(names, " and ") + " moved since this task started, and not by git on this computer. Check " + pronoun + " before merging.")
	}

	status, err := git(project, "status", "--porcelain")
	if err != nil {
		return failed("Failed to check git status")
	}
	if status != "" {
		return failed("Uncommitted changes in main repo. Commit or stash first.")
	}
	current, err := gitTrim(project, "rev-parse", "--abbrev-ref", "HEAD")
	if err != nil {
		return failed("Not a git repository")
	}
	if current != target {
		if _, err := git(project, "checkout", target); err != nil {
			if strings.Contains(err.Error(), "Your local changes") {
				return failed("Uncommitted changes would be overwritten")
			}
			return failed("Failed to checkout " + target)
		}
	}

	if message == "" {
		message = strings.ReplaceAll(branchTimestamp.ReplaceAllString(branch, ""), "-", " ")
	}
	_, err = git(project, "merge", "--squash", branch)
	if err == nil {
		_, err = git(project, "commit", "-m", message)
	}
	if err != nil {
		if _, abortErr := git(project, "merge", "--abort"); abortErr != nil {
			git(project, "reset", "--hard", "HEAD")
		}
		if current != target {
			git(project, "checkout", current)
		}
		if strings.Contains(err.Error(), "CONFLICT") {
			return failed("Merge conflicts. Resolve manually.")
		}
		return failed("Merge failed")
	}
	return outcome{Success: true, MergedBranch: branch}
}

// refsMovedOutsideGit are the recorded refs that have since moved other than
// through git on the host. Every move git makes appends its old and new SHA to
// the ref's reflog, which a sandbox cannot write, so the SHAs git has moved a
// ref to from the recorded one are the ones it may point at. A ref since
// deleted protects nothing and is not reported.
func refsMovedOutsideGit(project string, recorded map[string]string) []string {
	commonDir := mainGitDirOf(project)
	if commonDir == "" || len(recorded) == 0 {
		return nil
	}
	refs := make([]string, 0, len(recorded))
	for ref := range recorded {
		refs = append(refs, ref)
	}
	sort.Strings(refs)
	var moved []string
	for _, ref := range refs {
		from := recorded[ref]
		tip, err := gitTrim(project, "rev-parse", "--verify", "--quiet", ref)
		if err != nil {
			continue
		}
		if tip != from && !reachedByGit(filepath.Join(commonDir, "logs", ref), from, tip) {
			moved = append(moved, ref)
		}
	}
	return moved
}

func reachedByGit(reflog, from, tip string) bool {
	raw, err := os.ReadFile(reflog)
	if err != nil {
		return false
	}
	reached := map[string]bool{from: true}
	for _, entry := range strings.Split(string(raw), "\n") {
		fields := strings.SplitN(entry, " ", 3)
		if len(fields) >= 2 && reached[fields[0]] {
			reached[fields[1]] = true
		}
	}
	return reached[tip]
}

func shipWorktree(project, branch, message string) outcome {
	if worktree, ok := board.WorktreeOf(project, branch); ok {
		if status, err := gitTrim(worktree, "status", "--porcelain"); err == nil && status != "" {
			return failed("Uncommitted changes in worktree. Commit or stash first.")
		}
	}
	target := ""
	if task, _ := board.TaskOnBranch(project, branch); task != nil {
		target = task.MergeTarget
	}
	result := mergeWorktreeBranch(project, branch, message, target)
	if !result.Success && strings.Contains(result.Error, "conflict") {
		result.ConflictFiles = &[]string{}
	}
	return result
}
