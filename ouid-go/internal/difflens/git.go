package difflens

import (
	"github.com/ouijit/ouijit/ouid-go/internal/gitdiff"
	"github.com/ouijit/ouijit/ouid-go/internal/gitops"
)

const maxDiffFiles = 300

func filesInDiff(worktree, base string) []gitdiff.ChangedFile {
	files := gitops.FilesInDiff(worktree, base)
	return files[:min(len(files), maxDiffFiles)]
}

// fileDiff reads a file the way the pane does: against base under the same
// `--merge-base` comparison as its listing, or whole where it is untracked
// and so in no revision.
func fileDiff(worktree string, base *string, file gitdiff.ChangedFile) *gitdiff.FileDiff {
	if base != nil && *base != "" && file.Status != "?" {
		return gitops.WorktreeFileDiff(worktree, *base, file.Path, file.OldPath, nil)
	}
	return gitops.FileDiff(worktree, file.Path, nil, file.Status == "?")
}
