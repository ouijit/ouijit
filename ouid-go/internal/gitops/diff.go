package gitops

import (
	"fmt"
	"strconv"
	"strings"

	"github.com/ouijit/ouijit/ouid-go/internal/gitdiff"
)

func contextArgs(contextLines *int) []string {
	if contextLines == nil {
		return nil
	}
	return []string{fmt.Sprintf("-U%d", *contextLines)}
}

// readFileDiff runs one file's git diff. quiet is for --no-index, which exits
// 1 to mean the two differ while still writing the diff.
func readFileDiff(dir, file string, quiet bool, args ...string) *gitdiff.FileDiff {
	out, err := Git(dir, append([]string{"diff"}, args...)...)
	if err != nil && !quiet {
		return nil
	}
	return gitdiff.ToFileDiff(file, out)
}

// FileDiff is one file against HEAD, or the whole of it as additions when it is
// untracked; callers already have the status, so it is not probed here.
func FileDiff(dir, file string, contextLines *int, untracked bool) *gitdiff.FileDiff {
	if untracked {
		return readFileDiff(dir, file, true, append(append([]string{"--no-index"}, contextArgs(contextLines)...), "/dev/null", file)...)
	}
	return readFileDiff(dir, file, false, append(contextArgs(contextLines), "HEAD", "--", file)...)
}

// WorktreeFileDiff is one file under the comparison gitFileStatus lists, so its
// hunks match the counts in that row. A rename needs oldPath: git pairs the two
// sides only when both are in the pathspec.
func WorktreeFileDiff(dir, base, file, oldPath string, contextLines *int) *gitdiff.FileDiff {
	args := append(contextArgs(contextLines), "--merge-base", base, "--", file)
	if oldPath != "" && oldPath != file {
		args = append(args, oldPath)
	}
	return readFileDiff(dir, file, false, args...)
}

type worktreeDiffSummary struct {
	FilesChanged int                   `json:"filesChanged"`
	Insertions   int                   `json:"insertions"`
	Deletions    int                   `json:"deletions"`
	Files        []gitdiff.ChangedFile `json:"files"`
}

func worktreeDiff(project, branch, target string) *worktreeDiffSummary {
	if target == "" {
		target = MainBranch(project)
	}
	rng := target + "..." + branch
	type count struct{ add, del int }
	stats := map[string]count{}
	summary := &worktreeDiffSummary{Files: []gitdiff.ChangedFile{}}
	if numstat, err := gitTrim(project, "diff", "--numstat", rng); err == nil && numstat != "" {
		for _, line := range strings.Split(numstat, "\n") {
			parts := strings.Split(line, "\t")
			if len(parts) < 3 {
				continue
			}
			add, _ := strconv.Atoi(parts[0])
			del, _ := strconv.Atoi(parts[1])
			stats[parts[2]] = count{add, del}
			summary.Insertions += add
			summary.Deletions += del
		}
	}
	nameStatus, err := gitTrim(project, "diff", "--name-status", rng)
	if err != nil {
		return nil
	}
	if nameStatus != "" {
		for _, line := range strings.Split(nameStatus, "\n") {
			parts := strings.Split(line, "\t")
			if len(parts) < 2 {
				continue
			}
			f := gitdiff.ChangedFile{Path: parts[1], Status: parts[0][:1]}
			if f.Status == "R" && len(parts) >= 3 {
				f.Path, f.OldPath = parts[2], parts[1]
			}
			c := stats[f.Path]
			f.Additions, f.Deletions = c.add, c.del
			summary.Files = append(summary.Files, f)
		}
	}
	summary.FilesChanged = len(summary.Files)
	return summary
}

// BranchDiffPin is the merge base and head as SHAs, which move where branch
// names stay put; "" when either end cannot be resolved.
func BranchDiffPin(dir, rev, target string) string {
	if target == "" {
		target = MainBranch(dir)
	}
	mergeBase, err := gitTrim(dir, "merge-base", target, rev)
	if err != nil || mergeBase == "" {
		return ""
	}
	head, err := gitTrim(dir, "rev-parse", rev)
	if err != nil || head == "" {
		return ""
	}
	return mergeBase + ".." + head
}
