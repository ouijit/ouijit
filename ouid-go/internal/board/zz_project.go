package board

import (
	"github.com/ouijit/ouijit/ouid-go/internal/core"
	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
)

// Until the projects slice lands its own add-project.
func init() {
	core.AtRecover(func() {
		if ipc.HasHandler("add-project") {
			return
		}
		ipc.Handle("add-project", func(a ipc.Args) (any, error) {
			if err := ensureProject(a.String(0)); err != nil {
				return map[string]any{"success": false, "error": err.Error()}, nil
			}
			return map[string]any{"success": true}, nil
		})
	})
}
