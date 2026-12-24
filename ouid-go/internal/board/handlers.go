package board

import (
	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
)

func init() {
	ipc.Handle("task:create", func(a ipc.Args) (any, error) {
		return createTodo(a.String(0), a.String(1), a.String(2)), nil
	})
	ipc.Handle("task:create-and-start", func(a ipc.Args) (any, error) {
		return createTaskWorktree(a.String(0), a.String(1), a.String(2), a.String(3)), nil
	})
	ipc.Handle("task:start", func(a ipc.Args) (any, error) {
		return beginTask(a.String(0), int(a.Int(1)), a.String(2)), nil
	})
	ipc.Handle("task:get-all", func(a ipc.Args) (any, error) {
		return TasksWithWorkspaces(a.String(0)), nil
	})
	ipc.Handle("task:get-by-number", func(a ipc.Args) (any, error) {
		if t := TaskWithWorkspace(a.String(0), int(a.Int(1))); t != nil {
			return t, nil
		}
		return nil, nil
	})
	ipc.Handle("task:set-status", func(a ipc.Args) (any, error) {
		return SetStatus(a.String(0), int(a.Int(1)), a.String(2)), nil
	})
	ipc.Handle("task:trash", func(a ipc.Args) (any, error) {
		return trashTask(a.String(0), int(a.Int(1))), nil
	})
	ipc.Handle("task:trash-risk", func(a ipc.Args) (any, error) {
		if risk := taskTrashRisk(a.String(0), int(a.Int(1))); risk != nil {
			return risk, nil
		}
		return nil, nil
	})
	ipc.Handle("trash:list", func(ipc.Args) (any, error) {
		return listTrash(""), nil
	})
	ipc.Handle("trash:purge-task", func(a ipc.Args) (any, error) {
		return purgeTask(a.String(0), int(a.Int(1)), true), nil
	})
	ipc.Handle("trash:empty", func(ipc.Args) (any, error) {
		PurgeTrash(true)
		return nil, nil
	})
	ipc.Handle("task:restore", func(a ipc.Args) (any, error) {
		return restoreTask(a.String(0), int(a.Int(1))), nil
	})
	ipc.Handle("task:set-merge-target", func(a ipc.Args) (any, error) {
		return setField(a.String(0), int(a.Int(1)), "merge_target", a.String(2)), nil
	})
	ipc.Handle("task:set-surface", func(a ipc.Args) (any, error) {
		return setField(a.String(0), int(a.Int(1)), "surface", a.String(2)), nil
	})
	ipc.Handle("task:set-name", func(a ipc.Args) (any, error) {
		return setField(a.String(0), int(a.Int(1)), "name", a.String(2)), nil
	})
	ipc.Handle("task:set-description", func(a ipc.Args) (any, error) {
		return setDescription(a.String(0), int(a.Int(1)), a.String(2)), nil
	})
	ipc.Handle("task:reorder", func(a ipc.Args) (any, error) {
		return reorderTask(a.String(0), int(a.Int(1)), a.String(2), int(a.Int(3))), nil
	})
	ipc.Handle("task:check-worktree", func(a ipc.Args) (any, error) {
		return checkTaskWorktree(a.String(0), int(a.Int(1))), nil
	})
	ipc.Handle("task:recover", func(a ipc.Args) (any, error) {
		return recoverTaskWorktree(a.String(0), int(a.Int(1))), nil
	})
	ipc.Handle("task:create-from-task", func(a ipc.Args) (any, error) {
		return createFromTask(a.String(0), int(a.Int(1)), a.String(2)), nil
	})
	ipc.Handle("task:set-parent", func(a ipc.Args) (any, error) {
		var parent *int
		if !a.IsNull(2) {
			n := int(a.Int(2))
			parent = &n
		}
		return setParent(a.String(0), int(a.Int(1)), parent, a.String(3)), nil
	})

	ipc.Handle("worktree:validate-branch-name", func(a ipc.Args) (any, error) {
		return validateBranchName(a.String(0), a.String(1)), nil
	})
	ipc.Handle("worktree:generate-branch-name", func(a ipc.Args) (any, error) {
		n, err := nextTaskNumber(a.String(0))
		if err != nil {
			return nil, err
		}
		return generateBranchName(a.String(1), n), nil
	})
	ipc.Handle("worktree:list", func(a ipc.Args) (any, error) {
		return listWorktrees(a.String(0)), nil
	})

	ipc.Handle("hooks:get", func(a ipc.Args) (any, error) {
		return Hooks(a.String(0)), nil
	})
	ipc.Handle("hooks:save", func(a ipc.Args) (any, error) {
		var hook map[string]any
		if err := a.Bind(1, &hook); err != nil {
			return nil, err
		}
		return saveHook(a.String(0), hook), nil
	})
	ipc.Handle("hooks:delete", func(a ipc.Args) (any, error) {
		return deleteHook(a.String(0), a.String(1)), nil
	})
}
