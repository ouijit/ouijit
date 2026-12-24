// Package difflens is a diff read through a lens: an agent's grouping of a
// change into parts, what a reader has folded away in a worktree's diff, and
// the history signals both are drawn with.
package difflens

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"github.com/ouijit/ouijit/ouid-go/internal/gitdiff"
	"github.com/ouijit/ouijit/ouid-go/internal/gitops"
	"strings"

	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
)

// Target is a worktree diff as the window names it. A nil or `HEAD` base
// leaves the uncommitted changes; Files are what the pane is showing, for the
// pin a read compares.
type Target struct {
	ProjectPath  string                 `json:"projectPath"`
	WorktreePath string                 `json:"worktreePath"`
	Base         *string                `json:"base"`
	Branch       *string                `json:"branch"`
	MergeTarget  string                 `json:"mergeTarget"`
	Title        *string                `json:"title"`
	Description  string                 `json:"description"`
	Files        *[]gitdiff.ChangedFile `json:"files"`
}

type worktreeSubject struct{ t Target }

func (w worktreeSubject) ProjectPath() string  { return w.t.ProjectPath }
func (w worktreeSubject) EmptyMessage() string { return "There are no changes to group" }
func (w worktreeSubject) DropWhenStale() bool  { return false }

func worktreeKeyPrefix(worktree string) string { return "wt:" + worktree + ":" }

// Key includes the base: two comparisons of one worktree list different
// changes, and a lens over one does not describe the other.
func (w worktreeSubject) Key() string {
	base := "HEAD"
	if w.t.Base != nil {
		base = *w.t.Base
	}
	return worktreeKeyPrefix(w.t.WorktreePath) + base
}

func (w worktreeSubject) uncommitted() bool {
	b := w.t.Base
	return b == nil || *b == "" || *b == "HEAD" || (w.t.Branch != nil && *b == *w.t.Branch)
}

func (w worktreeSubject) ListFiles() ([]gitdiff.ChangedFile, error) {
	base := ""
	if w.t.Base != nil {
		base = *w.t.Base
	}
	return filesInDiff(w.t.WorktreePath, base), nil
}

func (w worktreeSubject) DiffFor(file gitdiff.ChangedFile) *gitdiff.FileDiff {
	return fileDiff(w.t.WorktreePath, w.t.Base, file)
}

// Pin carries the change's shape, since `--merge-base` runs through to
// uncommitted edits and two SHAs alone would call a lens fresh while the
// reader types under it. Against another ref the revisions go in front, read
// from merge-base(base, HEAD), which an unrelated commit on the base does not
// move.
func (w worktreeSubject) Pin(files []gitdiff.ChangedFile) string {
	if files == nil && w.t.Files != nil {
		files = *w.t.Files
	}
	if files == nil {
		files, _ = w.ListFiles()
	}
	rows := make([]string, len(files))
	for i, f := range files {
		rows[i] = fmt.Sprintf("%s:%s:%d:%d", f.Status, f.Path, f.Additions, f.Deletions)
	}
	sum := sha256.Sum256([]byte(strings.Join(rows, "\n")))
	shape := "shape:" + hex.EncodeToString(sum[:])[:16]
	if w.t.Branch != nil && *w.t.Branch != "" && !w.uncommitted() {
		target := *w.t.Base
		if revisions := gitops.BranchDiffPin(w.t.WorktreePath, "HEAD", target); revisions != "" {
			return revisions + "+" + shape
		}
	}
	return shape
}

func (w worktreeSubject) Describe() Description {
	what := "the uncommitted changes"
	if !w.uncommitted() {
		what = "the changes against " + *w.t.Base
	}
	heading := w.t.WorktreePath
	if w.t.Title != nil {
		heading = *w.t.Title
	} else if w.t.Branch != nil {
		heading = *w.t.Branch
	}
	return Description{
		Lead:    "You are grouping " + what + " in a working tree so they can be read in a sensible order.",
		Heading: "# " + heading,
		Body:    w.t.Description,
	}
}

func init() {
	ipc.Handle("diff-lens:get", func(a ipc.Args) (any, error) {
		var t Target
		if err := a.Bind(0, &t); err != nil {
			return nil, err
		}
		lens, err := ReadLens(worktreeSubject{t})
		if lens == nil || err != nil {
			return nil, err
		}
		return lens, nil
	})
	ipc.Handle("diff-lens:run", func(a ipc.Args) (any, error) {
		var t Target
		if err := a.Bind(0, &t); err != nil {
			return nil, err
		}
		return WriteLens(worktreeSubject{t}, a.String(1)), nil
	})
	ipc.Handle("diff-folds:list", func(a ipc.Args) (any, error) { return foldsInDiff(a.String(0)) })
	ipc.Handle("diff-folds:set", func(a ipc.Args) (any, error) {
		var changes []FoldChange
		if err := a.Bind(1, &changes); err != nil {
			return nil, err
		}
		return setFolds(a.String(0), changes)
	})
}
