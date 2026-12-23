package gitops

import (
	"github.com/ouijit/ouijit/ouid-go/internal/board"
	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
)

func optionalInt(a ipc.Args, i int) *int {
	if a.IsNull(i) {
		return nil
	}
	n := int(a.Int(i))
	return &n
}

func init() {
	ipc.Handle("get-git-status", func(a ipc.Args) (any, error) {
		return getGitStatus(a.String(0)), nil
	})
	ipc.Handle("get-git-file-status", func(a ipc.Args) (any, error) {
		var defaults *struct {
			ProjectPath string `json:"projectPath"`
			MergeTarget string `json:"mergeTarget"`
		}
		if err := a.Bind(2, &defaults); err != nil {
			return nil, err
		}
		defaultBase := ""
		if defaults != nil {
			defaultBase = board.DefaultDiffBase(defaults.ProjectPath, defaults.MergeTarget)
		}
		return gitFileStatus(a.String(0), a.String(1), defaultBase), nil
	})
	ipc.Handle("get-git-dropdown-info", func(a ipc.Args) (any, error) {
		return gitDropdownInfo(a.String(0)), nil
	})
	ipc.Handle("git-diff-bases", func(a ipc.Args) (any, error) {
		return listDiffBases(a.String(0)), nil
	})
	ipc.Handle("git-fetch-diff-base", func(a ipc.Args) (any, error) {
		return fetchDiffBase(a.String(0), a.String(1)), nil
	})
	ipc.Handle("git-checkout", func(a ipc.Args) (any, error) {
		return checkoutBranch(a.String(0), a.String(1)), nil
	})
	ipc.Handle("git-create-branch", func(a ipc.Args) (any, error) {
		return createBranch(a.String(0), a.String(1)), nil
	})
	ipc.Handle("git-merge-into-main", func(a ipc.Args) (any, error) {
		return mergeIntoMain(a.String(0)), nil
	})
	ipc.Handle("get-file-diff", func(a ipc.Args) (any, error) {
		return FileDiff(a.String(0), a.String(1), optionalInt(a, 2), a.Bool(3)), nil
	})

	ipc.Handle("worktree:get-diff", func(a ipc.Args) (any, error) {
		return worktreeDiff(a.String(0), a.String(1), a.String(2)), nil
	})
	ipc.Handle("worktree:get-file-diff", func(a ipc.Args) (any, error) {
		return WorktreeFileDiff(a.String(0), a.String(1), a.String(2), a.String(3), optionalInt(a, 4)), nil
	})
	ipc.Handle("worktree:merge", func(a ipc.Args) (any, error) {
		return mergeWorktreeBranch(a.String(0), a.String(1), "", ""), nil
	})
	ipc.Handle("worktree:ship", func(a ipc.Args) (any, error) {
		return shipWorktree(a.String(0), a.String(1), a.String(2)), nil
	})
	ipc.Handle("worktree:list-branches", func(a ipc.Args) (any, error) {
		return listBranches(a.String(0)), nil
	})
	ipc.Handle("worktree:get-main-branch", func(a ipc.Args) (any, error) {
		return MainBranch(a.String(0)), nil
	})

	ipc.Handle("open-file-in-editor", func(a ipc.Args) (any, error) {
		return openFileInEditor(a.String(0), a.String(1), a.String(2), int(a.Int(3))), nil
	})
}
