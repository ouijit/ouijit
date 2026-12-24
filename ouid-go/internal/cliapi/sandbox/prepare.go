package sandbox

import (
	"crypto/sha1"
	"encoding/hex"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/ouijit/ouijit/ouid-go/internal/paths"
	"github.com/ouijit/ouijit/ouid-go/internal/store"
)

// Context is what a sandbox needs to know of the session it wraps.
type Context struct {
	ProjectPath  string
	TaskID       *int
	WorktreePath string
	Settings     string
	Cwd          string
	APIPort      int
	// ReadPaths are folders it may also read and not write, such as every project for Chat.
	ReadPaths []string
}

// CacheDir is a project's package-manager cache, shared by its worktrees and granted by every backend.
func CacheDir(project string) string {
	sum := sha1.Sum([]byte(project))
	return filepath.Join(paths.UserData(), "sandbox-cache", hex.EncodeToString(sum[:])[:10])
}

func CommandDir() string { return paths.WrapperBinDir() }

// Prepare is the environment a Custom launcher is given: hints of what Ouijit
// would have granted, every one computed on the host and none read from the worktree.
func Prepare(ctx Context) map[string]string {
	cache := CacheDir(ctx.ProjectPath)
	_ = os.MkdirAll(cache, 0o755)
	worktree := ctx.WorktreePath
	if worktree == "" {
		worktree = ctx.Cwd
	}
	env := map[string]string{
		"OUIJIT_SANDBOX_WORKTREE":    worktree,
		"OUIJIT_SANDBOX_HOOK_PORT":   strconv.Itoa(ctx.APIPort),
		"OUIJIT_SANDBOX_CACHE_DIR":   cache,
		"OUIJIT_SANDBOX_WRAPPER_DIR": paths.OuijitDir(),
		"OUIJIT_SANDBOX_CLI_DIR":     CommandDir(),
	}
	if dirs, files, gitDir, ok := gitGrants(ctx); ok {
		env["OUIJIT_SANDBOX_GIT_DIR"] = gitDir
		env["OUIJIT_SANDBOX_GIT_WRITABLE_DIRS"] = strings.Join(dirs, ":")
		env["OUIJIT_SANDBOX_GIT_WRITABLE_FILES"] = strings.Join(files, ":")
	}
	return env
}

func mainGitDir(project string) string {
	dotGit := filepath.Join(project, ".git")
	st, err := os.Stat(dotGit)
	if err != nil {
		return ""
	}
	if st.IsDir() {
		return dotGit
	}
	out, err := exec.Command("git", "-C", project, "rev-parse", "--path-format=absolute", "--git-common-dir").Output()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}

func worktreeAdminDir(common, worktree string) string {
	root := filepath.Join(common, "worktrees")
	real, err := filepath.EvalSymlinks(worktree)
	if err != nil {
		return ""
	}
	entries, _ := os.ReadDir(root)
	for _, e := range entries {
		entry := filepath.Join(root, e.Name())
		raw, err := os.ReadFile(filepath.Join(entry, "gitdir"))
		if err != nil {
			continue
		}
		target := strings.TrimSpace(string(raw))
		if !filepath.IsAbs(target) {
			target = filepath.Join(entry, target)
		}
		dir, err := filepath.EvalSymlinks(filepath.Dir(target))
		if filepath.Base(target) == ".git" && err == nil && dir == real {
			return entry
		}
	}
	return ""
}

func gitGrants(ctx Context) (dirs, files []string, gitDir string, ok bool) {
	gitDir = mainGitDir(ctx.ProjectPath)
	if gitDir == "" {
		return nil, nil, "", false
	}
	dirs = []string{filepath.Join(gitDir, "objects")}
	if ctx.TaskID == nil {
		return dirs, nil, gitDir, true
	}
	var worktree, branch *string
	if store.DB().QueryRow(`SELECT worktree_path, branch FROM tasks WHERE project_path = ? AND task_number = ?`,
		ctx.ProjectPath, *ctx.TaskID).Scan(&worktree, &branch) != nil || worktree == nil || branch == nil || *worktree == "" || *branch == "" {
		return dirs, nil, gitDir, true
	}
	admin := worktreeAdminDir(gitDir, *worktree)
	if admin == "" {
		return dirs, nil, gitDir, true
	}
	dirs = append(dirs, admin)
	ref := filepath.Join(gitDir, "refs", "heads", *branch)
	files = []string{ref, ref + ".lock", filepath.Join(gitDir, "logs", "refs", "heads", *branch), filepath.Join(gitDir, "packed-refs.lock")}
	return dirs, files, gitDir, true
}

// Wrap runs launch inside the backend spec names, under ctx.
func Wrap(spec Spec, launch Launch, ctx Context) (Launch, string, error) {
	switch spec.Provider {
	case "custom":
		env := map[string]string{}
		for k, v := range launch.Env {
			env[k] = v
		}
		for k, v := range Prepare(ctx) {
			env[k] = v
		}
		launch.Env = env
		roots := []string{ctx.Cwd}
		if ctx.WorktreePath != "" && ctx.WorktreePath != ctx.Cwd {
			roots = append(roots, ctx.WorktreePath)
		}
		wrapped, err := CustomLaunch(Launcher(spec.Settings), launch, roots)
		return wrapped, ctx.Cwd, err
	case "nono":
		wrapped, err := nonoWrap(launch, ctx)
		return wrapped, ctx.Cwd, err
	}
	return Launch{}, "", fmt.Errorf("No sandbox called %s", spec.Provider)
}
