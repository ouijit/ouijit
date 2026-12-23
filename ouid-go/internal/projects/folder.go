package projects

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"

	"github.com/ouijit/ouijit/ouid-go/internal/api"
	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
	"github.com/ouijit/ouijit/ouid-go/internal/paths"
	"github.com/ouijit/ouijit/ouid-go/internal/sessions"
	"github.com/ouijit/ouijit/ouid-go/internal/store"
)

const projectsFolderKey = "projects:folder"

// DefaultFolder is where new projects go: the setting, else ~/Ouijit/projects.
func DefaultFolder() string {
	if configured, _ := store.GlobalSetting(projectsFolderKey); filepath.IsAbs(configured) {
		return configured
	}
	return filepath.Join(paths.Home(), "Ouijit", "projects")
}

func setDefaultFolder(dir string) { _ = store.SetGlobalSetting(projectsFolderKey, dir) }

// newProjectPath is where a project folder called name goes, or why it can't:
// relative-parent, escapes-parent or taken. A nil parentDir is the projects folder.
func newProjectPath(name string, parentDir *string) (parent, project, problem string) {
	parent = DefaultFolder()
	if parentDir != nil {
		parent = *parentDir
	}
	if !filepath.IsAbs(parent) {
		return parent, "", "relative-parent"
	}
	project = filepath.Join(parent, name)
	if !strings.HasPrefix(project, filepath.Clean(parent)+string(filepath.Separator)) {
		return parent, project, "escapes-parent"
	}
	if _, err := os.Lstat(project); err == nil {
		return parent, project, "taken"
	}
	return parent, project, ""
}

func registerProduced(project, source string) error {
	added := AddExisting(project, source)
	if !added.Success {
		return fmt.Errorf("%s is on disk, but registering it as a project failed: %s", project, added.Error)
	}
	setDefaultFolder(filepath.Dir(project))
	return nil
}

const gitRequired = "Git is required. Install via `xcode-select --install` (macOS) or your package manager (Linux)."

var createProblems = map[string]string{
	"relative-parent": "The project location must be an absolute path",
	"escapes-parent":  "Invalid project name",
	"taken":           "A project with this name already exists",
}

func failure(message string) map[string]any {
	return map[string]any{"success": false, "error": message}
}

func createProject(name string, parentDir *string) map[string]any {
	parent, project, problem := newProjectPath(name, parentDir)
	if problem != "" {
		return failure(createProblems[problem])
	}
	if err := os.MkdirAll(parent, 0o755); err != nil {
		return failure(err.Error())
	}
	if err := os.Mkdir(project, 0o755); err != nil {
		return failure(err.Error())
	}
	cmd := exec.Command("git", "init")
	cmd.Dir = project
	if err := cmd.Run(); err != nil {
		_ = os.RemoveAll(project)
		return failure(gitRequired)
	}
	if err := registerProduced(project, "created"); err != nil {
		return failure(err.Error())
	}
	return map[string]any{"success": true, "projectPath": project}
}

func git(dir string, args ...string) (string, error) {
	cmd := exec.Command("git", args...)
	cmd.Dir = dir
	out, err := cmd.Output()
	return strings.TrimSpace(string(out)), err
}

func initGitRepo(folder string, initialCommit bool) map[string]any {
	info, err := os.Stat(folder)
	if err != nil {
		return failure(nodeStatError(err, folder))
	}
	if !info.IsDir() {
		return failure("Path is not a directory")
	}
	if _, err := os.Stat(filepath.Join(folder, ".git")); err == nil {
		return map[string]any{"success": true}
	}
	if _, err := git(folder, "init"); err != nil {
		return failure("Could not initialize git. Install via `xcode-select --install` (macOS) or your package manager (Linux).")
	}
	if initialCommit {
		if _, err := git(folder, "add", "-A"); err == nil {
			name, _ := git(folder, "config", "user.name")
			email, _ := git(folder, "config", "user.email")
			args := []string{"commit", "-m", "Initial commit"}
			if name == "" || email == "" {
				args = append([]string{"-c", "user.name=Ouijit", "-c", "user.email=noreply@ouijit.dev"}, args...)
			}
			_, _ = git(folder, args...)
		}
	}
	return map[string]any{"success": true}
}

type affectedProject struct {
	Path              string `json:"path"`
	Name              string `json:"name"`
	HasActiveSessions bool   `json:"hasActiveSessions"`
}

func activeProjects() map[string]bool {
	out := map[string]bool{}
	for _, s := range sessions.List() {
		out[s.ProjectPath] = true
	}
	return out
}

func projectsIn(folder string) ([]affectedProject, error) {
	rs, err := store.DB().Query(`SELECT path, name FROM projects ORDER BY sort_order, name COLLATE NOCASE`)
	if err != nil {
		return nil, err
	}
	defer rs.Close()
	active := activeProjects()
	out := []affectedProject{}
	for rs.Next() {
		var p affectedProject
		if err := rs.Scan(&p.Path, &p.Name); err != nil {
			return nil, err
		}
		if filepath.Dir(p.Path) == folder {
			p.HasActiveSessions = active[p.Path]
			out = append(out, p)
		}
	}
	return out, rs.Err()
}

func prepareFolderChange(folder string) (any, error) {
	if !filepath.IsAbs(folder) {
		return map[string]any{"status": "invalid", "error": "The projects folder must be an absolute path", "affected": []any{}}, nil
	}
	if folder == DefaultFolder() {
		return map[string]any{"status": "unchanged", "affected": []any{}}, nil
	}
	affected, err := projectsIn(DefaultFolder())
	if err != nil {
		return nil, err
	}
	if len(affected) == 0 {
		setDefaultFolder(folder)
		return map[string]any{"status": "committed", "affected": []any{}}, nil
	}
	return map[string]any{"status": "needs-decision", "affected": affected}, nil
}

type moved struct {
	From string `json:"from"`
	To   string `json:"to"`
}

type movedFailure struct {
	Path  string `json:"path"`
	Error string `json:"error"`
}

func applyFolderChange(folder, action string) (any, error) {
	affected, err := projectsIn(DefaultFolder())
	if err != nil {
		return nil, err
	}
	failed := []movedFailure{}
	movedList := []moved{}
	switch action {
	case "move":
		var movable []string
		for _, p := range affected {
			if p.HasActiveSessions {
				failed = append(failed, movedFailure{p.Path, "Close its running terminal sessions first"})
			} else {
				movable = append(movable, p.Path)
			}
		}
		m, f := moveProjects(movable, folder)
		movedList, failed = m, append(failed, f...)
		if len(failed) == 0 {
			setDefaultFolder(folder)
		}
		return map[string]any{"committed": len(failed) == 0, "moved": movedList, "failed": failed}, nil
	case "forget":
		for _, p := range affected {
			if err := Remove(p.Path); err != nil {
				failed = append(failed, movedFailure{p.Path, err.Error()})
			}
		}
	}
	setDefaultFolder(folder)
	return map[string]any{"committed": true, "moved": movedList, "failed": failed}, nil
}

func moveProjects(projects []string, folder string) ([]moved, []movedFailure) {
	movedList, failed := []moved{}, []movedFailure{}
	failAll := func(message string) ([]moved, []movedFailure) {
		for _, p := range projects {
			failed = append(failed, movedFailure{p, message})
		}
		return movedList, failed
	}
	if !filepath.IsAbs(folder) {
		return failAll("The new folder must be an absolute path")
	}
	for _, p := range projects {
		if folder == p || strings.HasPrefix(folder, p+string(filepath.Separator)) {
			return failAll(fmt.Sprintf(`The new folder is inside "%s"`, filepath.Base(p)))
		}
	}
	if err := os.MkdirAll(folder, 0o755); err != nil {
		return failAll(err.Error())
	}
	for _, p := range projects {
		if !Registered(p) {
			failed = append(failed, movedFailure{p, "Not a registered project"})
			continue
		}
		target := filepath.Join(folder, filepath.Base(p))
		if target == p {
			continue
		}
		if _, err := os.Lstat(target); err == nil {
			failed = append(failed, movedFailure{p, fmt.Sprintf(`A folder named "%s" already exists there`, filepath.Base(p))})
			continue
		}
		if err := os.Rename(p, target); err != nil {
			message := err.Error()
			if errors.Is(err, syscall.EXDEV) {
				message = "Cannot move across disks. Pick a folder on the same volume."
			}
			failed = append(failed, movedFailure{p, message})
			continue
		}
		if err := renamePath(p, target); err != nil {
			_ = os.Rename(target, p)
			failed = append(failed, movedFailure{p, err.Error()})
			continue
		}
		_, _ = git(target, "worktree", "repair")
		movedList = append(movedList, moved{p, target})
	}
	return movedList, failed
}

// pathKeyedPrefixes are the global settings keyed by a project's path that follow it when it moves.
var pathKeyedPrefixes = []string{"canvas:", "worktree:", "experimental:", "customSandbox:"}

func renamePath(from, to string) error {
	tx, err := store.DB().Begin()
	if err != nil {
		return err
	}
	if _, err := tx.Exec(`PRAGMA defer_foreign_keys = ON`); err != nil {
		tx.Rollback()
		return err
	}
	for _, table := range []struct{ name, column string }{
		{"projects", "path"}, {"tasks", "project_path"}, {"project_counters", "project_path"},
		{"hooks", "project_path"}, {"scripts", "project_path"},
	} {
		if _, err := tx.Exec(`UPDATE `+table.name+` SET `+table.column+` = ? WHERE `+table.column+` = ?`, to, from); err != nil {
			tx.Rollback()
			return err
		}
	}
	for _, prefix := range pathKeyedPrefixes {
		if _, err := tx.Exec(`UPDATE OR REPLACE global_settings SET key = ? WHERE key = ?`, prefix+to, prefix+from); err != nil {
			tx.Rollback()
			return err
		}
	}
	return tx.Commit()
}

// CreateOn makes a project called name with the named machine's own ouid; the machines slice sets it.
var CreateOn = func(machine, name string, r *api.Request) (any, error) {
	return nil, api.Errorf(404, "No machine named %s", machine)
}

func init() {
	ipc.Handle("projects:get-default-folder", func(ipc.Args) (any, error) { return DefaultFolder(), nil })
	ipc.Handle("projects:prepare-folder-change", func(a ipc.Args) (any, error) { return prepareFolderChange(a.String(0)) })
	ipc.Handle("projects:apply-folder-change", func(a ipc.Args) (any, error) {
		return applyFolderChange(a.String(0), a.String(1))
	})
	ipc.Handle("init-git-repo", func(a ipc.Args) (any, error) { return initGitRepo(a.String(0), a.Bool(1)), nil })
	ipc.Handle("create-project", func(a ipc.Args) (any, error) {
		var options struct {
			Name      string  `json:"name"`
			ParentDir *string `json:"parentDir"`
		}
		_ = a.Bind(0, &options)
		return createProject(options.Name, options.ParentDir), nil
	})

	api.Handle("POST", "projects", func(r *api.Request) (any, error) {
		name, _ := r.Str("name")
		name = strings.TrimSpace(name)
		if name == "" {
			return nil, api.Errorf(400, "Missing name in body")
		}
		if machine, ok := r.Str("machine"); ok {
			return CreateOn(machine, name, r)
		}
		return createProject(name, nil), nil
	}, api.Mutating())
}
