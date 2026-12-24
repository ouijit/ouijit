// Package board is tasks, their worktrees and hooks, and the trash: what the
// board shows and the CLI's task commands move.
package board

import (
	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
	"github.com/ouijit/ouijit/ouid-go/internal/logx"
	"github.com/ouijit/ouijit/ouid-go/internal/store"
)

var log = logx.Scope("board")

func pushTaskEvent(channel string, payload map[string]any) { ipc.Push(channel, payload) }

func projectDefaultSandbox(project string) string {
	v, _ := store.GlobalSetting("defaultSandbox:" + project)
	return v
}
