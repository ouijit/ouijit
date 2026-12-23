// Package projects is ouid's projects slice: the project list, project
// images, global and project settings, themes and scripts.
package projects

import (
	"database/sql"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/ouijit/ouijit/ouid-go/internal/api"
	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
	"github.com/ouijit/ouijit/ouid-go/internal/paths"
	"github.com/ouijit/ouijit/ouid-go/internal/store"
)

type Project struct {
	Name            string `json:"name"`
	Path            string `json:"path"`
	IconColor       string `json:"iconColor,omitempty"`
	IconURL         string `json:"iconUrl,omitempty"`
	IconTransparent *bool  `json:"iconTransparent,omitempty"`
}

type row struct {
	path      string
	iconColor sql.NullString
	iconImage sql.NullString
}

func rows() ([]row, error) {
	rs, err := store.DB().Query(`SELECT path, icon_color, icon_image FROM projects ORDER BY sort_order, name COLLATE NOCASE`)
	if err != nil {
		return nil, err
	}
	defer rs.Close()
	var out []row
	for rs.Next() {
		var r row
		if err := rs.Scan(&r.path, &r.iconColor, &r.iconImage); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rs.Err()
}

func protectedRoots() []string {
	if runtime.GOOS != "darwin" {
		return nil
	}
	home := paths.Home()
	roots := []string{"/Volumes"}
	for _, dir := range []string{"Desktop", "Documents", "Downloads", "Library/Mobile Documents", "Library/CloudStorage"} {
		roots = append(roots, filepath.Join(home, dir))
	}
	return roots
}

// isProtected is a path under a folder macOS asks the user about before
// anyone may look inside, so its existence is never checked.
func isProtected(target string) bool {
	resolved := filepath.Clean(target)
	for _, root := range protectedRoots() {
		if resolved == root || strings.HasPrefix(resolved, root+string(filepath.Separator)) {
			return true
		}
	}
	return false
}

func exists(p string) bool {
	_, err := os.Stat(p)
	return err == nil
}

// List is every registered project still on disk, in the sidebar's order.
func List() ([]Project, error) {
	rs, err := rows()
	if err != nil {
		return nil, err
	}
	out := []Project{}
	for _, r := range rs {
		if !isProtected(r.path) && !exists(r.path) {
			continue
		}
		p := Project{Name: filepath.Base(r.path), Path: r.path, IconColor: r.iconColor.String}
		if r.iconImage.Valid && r.iconImage.String != "" {
			p.IconURL = iconURL(r.iconImage.String)
			t := iconIsTransparent(r.iconImage.String)
			p.IconTransparent = &t
		}
		out = append(out, p)
	}
	return out, nil
}

func Registered(path string) bool {
	var one int
	return store.DB().QueryRow(`SELECT 1 FROM projects WHERE path = ?`, path).Scan(&one) == nil
}

func register(path string) error {
	tx, err := store.DB().Begin()
	if err != nil {
		return err
	}
	if _, err := tx.Exec(`INSERT OR IGNORE INTO projects (path, name, sort_order) VALUES (?, ?, (SELECT COALESCE(MAX(sort_order), -1) + 1 FROM projects))`, path, filepath.Base(path)); err != nil {
		tx.Rollback()
		return err
	}
	if _, err := tx.Exec(`INSERT OR IGNORE INTO project_counters (project_path) VALUES (?)`, path); err != nil {
		tx.Rollback()
		return err
	}
	return tx.Commit()
}

type addResult struct {
	Success bool   `json:"success"`
	Error   string `json:"error,omitempty"`
	Reason  string `json:"reason,omitempty"`
}

func validateFolder(folder string) *addResult {
	info, err := os.Stat(folder)
	if err != nil {
		return &addResult{Error: nodeStatError(err, folder), Reason: "not-found"}
	}
	if !info.IsDir() {
		return &addResult{Error: "Path is not a directory", Reason: "not-a-directory"}
	}
	if _, err := os.Stat(filepath.Join(folder, ".git")); err != nil {
		return &addResult{Error: "Selected folder is not a git repository. Run `git init` or pick another folder.", Reason: "not-a-git-repo"}
	}
	return nil
}

func nodeStatError(err error, p string) string {
	if os.IsNotExist(err) {
		return "ENOENT: no such file or directory, stat '" + p + "'"
	}
	return err.Error()
}

// AddExisting registers a git repo as a project, as add-project and `ouijit project add` do.
func AddExisting(folder, source string) addResult {
	if bad := validateFolder(folder); bad != nil {
		return *bad
	}
	if err := register(folder); err != nil {
		return addResult{Error: err.Error()}
	}
	recordFirstProject(folder, source)
	rememberFolder(folder)
	return addResult{Success: true}
}

func recordFirstProject(folder, source string) {
	const key = "onboarding:state"
	state := map[string]any{"version": 1, "firstProjectPath": "", "source": "added", "seededTaskNumber": nil, "dismissed": false}
	if raw, ok := store.GlobalSetting(key); ok && raw != "" {
		var stored map[string]any
		if json.Unmarshal([]byte(raw), &stored) == nil && stored != nil {
			if p, ok := stored["firstProjectPath"].(string); ok && p != "" {
				return
			}
			for _, k := range []string{"firstProjectPath", "source", "seededTaskNumber", "dismissed"} {
				if v, ok := stored[k]; ok {
					state[k] = v
				}
			}
		}
	}
	list, err := List()
	if err != nil {
		return
	}
	if len(list) > 1 {
		state["dismissed"] = true
	} else {
		state["firstProjectPath"] = folder
		state["source"] = source
	}
	b, _ := json.Marshal(state)
	_ = store.SetGlobalSetting(key, string(b))
}

func rememberFolder(dir string) {
	const key = "folders:recent"
	var recent []string
	if raw, ok := store.GlobalSetting(key); ok {
		var stored []any
		if json.Unmarshal([]byte(raw), &stored) == nil {
			for _, v := range stored {
				if s, ok := v.(string); ok && s != dir {
					recent = append(recent, s)
				}
			}
		}
	}
	recent = append([]string{dir}, recent...)
	if len(recent) > 8 {
		recent = recent[:8]
	}
	b, _ := json.Marshal(recent)
	_ = store.SetGlobalSetting(key, string(b))
}

// Remove unregisters a project; its tasks, hooks and scripts go with it.
func Remove(path string) error {
	clearIcon(path)
	_, err := store.DB().Exec(`DELETE FROM projects WHERE path = ?`, path)
	for _, f := range removed {
		f(path)
	}
	return err
}

var removed []func(path string)

// OnRemoved runs f once a project has been removed, for what another slice keeps per project.
func OnRemoved(f func(path string)) { removed = append(removed, f) }

func reorder(order []string) error {
	listed := map[string]bool{}
	for _, p := range order {
		listed[p] = true
	}
	rs, err := rows()
	if err != nil {
		return err
	}
	all := append([]string{}, order...)
	for _, r := range rs {
		if !listed[r.path] {
			all = append(all, r.path)
		}
	}
	tx, err := store.DB().Begin()
	if err != nil {
		return err
	}
	for i, p := range all {
		if _, err := tx.Exec(`UPDATE projects SET sort_order = ? WHERE path = ?`, i, p); err != nil {
			tx.Rollback()
			return err
		}
	}
	return tx.Commit()
}

func success(err error) map[string]any { return map[string]any{"success": err == nil} }

func init() {
	ipc.Handle("get-projects", func(ipc.Args) (any, error) { return List() })
	ipc.Handle("refresh-projects", func(ipc.Args) (any, error) { return List() })
	ipc.Handle("get-home-path", func(ipc.Args) (any, error) { return paths.Home(), nil })
	ipc.Handle("get-hostname", func(ipc.Args) (any, error) { return os.Hostname() })
	ipc.Handle("add-project", func(a ipc.Args) (any, error) { return AddExisting(a.String(0), "added"), nil })
	ipc.Handle("remove-project", func(a ipc.Args) (any, error) {
		return map[string]any{"success": true}, Remove(a.String(0))
	})
	ipc.Handle("reorder-projects", func(a ipc.Args) (any, error) {
		var order []string
		_ = a.Bind(0, &order)
		return success(reorder(order)), nil
	})
	ipc.Handle("settings:set-project-icon-color", func(a ipc.Args) (any, error) {
		var color any
		if !a.IsNull(1) {
			color = a.String(1)
		}
		_, err := store.DB().Exec(`UPDATE projects SET icon_color = ? WHERE path = ?`, color, a.String(0))
		return success(err), nil
	})

	api.Handle("GET", "projects", func(*api.Request) (any, error) { return List() })
	api.Handle("POST", "projects/add", func(r *api.Request) (any, error) {
		p, ok := r.Str("path")
		if !ok || !filepath.IsAbs(p) {
			return nil, api.Errorf(400, "Missing an absolute path in body")
		}
		return AddExisting(p, "added"), nil
	}, api.Mutating())
}
