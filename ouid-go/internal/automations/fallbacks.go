package automations

import (
	"path/filepath"

	"github.com/ouijit/ouijit/ouid-go/internal/api"
	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
	"github.com/ouijit/ouijit/ouid-go/internal/store"
)

// lendProjects answers adding and listing projects until the slice that owns
// them is linked in; the CLI resolves every automation's --in through the list.
func lendProjects() {
	if !ipc.HasHandler("add-project") {
		ipc.Handle("add-project", func(a ipc.Args) (any, error) {
			dir := a.String(0)
			if _, err := store.DB().Exec(`INSERT OR IGNORE INTO projects (path, name) VALUES (?, ?)`,
				dir, filepath.Base(dir)); err != nil {
				return map[string]any{"success": false, "error": err.Error()}, nil
			}
			return map[string]any{"success": true}, nil
		})
	}
	if !api.Has("GET", "projects") {
		api.Handle("GET", "projects", func(*api.Request) (any, error) {
			out := []map[string]string{}
			for _, p := range allProjects() {
				out = append(out, map[string]string{"name": p.Name, "path": p.Path})
			}
			return out, nil
		}, api.Sandboxed(api.Read))
	}
}
