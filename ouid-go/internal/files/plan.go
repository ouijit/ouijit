package files

import (
	"errors"
	"io/fs"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"

	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
	"github.com/ouijit/ouijit/ouid-go/internal/logx"
)

var log = logx.Scope("plan")

type planWatch struct {
	stop   func()
	images map[string]func()
}

var (
	watchMu  sync.Mutex
	watchers = map[string]*planWatch{}
)

func init() {
	ipc.Handle("plan:read", func(a ipc.Args) (any, error) {
		resolved, ok := markdownPath(a.String(0))
		if !ok {
			return nil, nil
		}
		b, err := os.ReadFile(resolved)
		if err != nil {
			return nil, nil
		}
		return string(b), nil
	})
	ipc.Handle("plan:read-image", readPlanImage)
	ipc.Handle("plan:watch", watchPlan)
	ipc.Handle("plan:unwatch", func(a ipc.Args) (any, error) {
		resolved, _ := filepath.Abs(a.String(0))
		watchMu.Lock()
		defer watchMu.Unlock()
		if w := watchers[resolved]; w != nil {
			w.stop()
			for _, stop := range w.images {
				stop()
			}
		}
		delete(watchers, resolved)
		return nil, nil
	})
	ipc.Handle("plan:check-files-exist", func(a ipc.Args) (any, error) {
		root := a.String(0)
		var list []string
		_ = a.Bind(1, &list)
		out := map[string]bool{}
		for _, f := range list {
			resolved, err := resolveWithinBase(root, f)
			if err != nil {
				out[f] = false
				continue
			}
			_, err = os.Stat(resolved)
			out[f] = err == nil
		}
		return out, nil
	})
	ipc.Handle("plan:list-files", func(a ipc.Args) (any, error) { return listMarkdownFiles(a.String(0)), nil })
}

func markdownPath(p string) (string, bool) {
	resolved, err := filepath.Abs(p)
	return resolved, err == nil && strings.EqualFold(filepath.Ext(resolved), ".md")
}

func pushContent(planPath, resolved string) {
	b, err := os.ReadFile(resolved)
	if err != nil {
		if !errors.Is(err, fs.ErrNotExist) {
			log.Warn("failed to read plan file on change", "planPath", resolved, "error", err.Error())
		}
		return
	}
	ipc.Push("plan:content-changed", planPath, string(b))
}

func watchPlan(a ipc.Args) (any, error) {
	planPath := a.String(0)
	resolved, ok := markdownPath(planPath)
	if !ok {
		return map[string]bool{"success": false}, nil
	}
	watchMu.Lock()
	defer watchMu.Unlock()
	if watchers[resolved] != nil {
		return map[string]bool{"success": true}, nil
	}
	stop, err := watchFile(resolved, func() { pushContent(planPath, resolved) })
	if err != nil {
		log.Warn("failed to watch plan file", "planPath", resolved, "error", err.Error())
		return map[string]bool{"success": false}, nil
	}
	watchers[resolved] = &planWatch{stop: stop, images: map[string]func(){}}
	return map[string]bool{"success": true}, nil
}

// readPlanImage also watches the image while the plan is watched: the panel
// shows each image as it was read, so a changed image sends the plan again.
func readPlanImage(a ipc.Args) (any, error) {
	planPath := a.String(0)
	resolved, ok := markdownPath(planPath)
	if !ok {
		return nil, nil
	}
	file := markdownImageFile(resolved, a.String(1))
	watchMu.Lock()
	if w := watchers[resolved]; w != nil && w.images[file] == nil {
		stop, err := watchFile(file, func() { pushContent(planPath, resolved) })
		if err != nil {
			log.Warn("failed to watch plan image", "planPath", resolved, "error", err.Error())
		} else {
			w.images[file] = stop
		}
	}
	watchMu.Unlock()
	return ImageDataURL(file), nil
}

var queryOrFragment = regexp.MustCompile(`[?#].*$`)

func markdownImageFile(markdownPath, src string) string {
	src = queryOrFragment.ReplaceAllString(src, "")
	if decoded, err := url.PathUnescape(src); err == nil {
		src = decoded
	}
	if filepath.IsAbs(src) {
		return filepath.Clean(src)
	}
	return filepath.Join(filepath.Dir(markdownPath), src)
}

type symlinkEscape struct{}

func (symlinkEscape) Error() string { return "path escapes its base through a symlink" }

// resolveWithinBase follows symlinks to the real path and rejects one outside
// base, so a symlink planted in a worktree cannot reveal files outside it.
func resolveWithinBase(base, relative string) (string, error) {
	candidate := relative
	if !filepath.IsAbs(candidate) {
		candidate = filepath.Join(base, relative)
	}
	realBase, err := filepath.EvalSymlinks(base)
	if err != nil {
		return "", err
	}
	real := realLocation(candidate)
	if real != realBase && !strings.HasPrefix(real, realBase+string(filepath.Separator)) {
		log.Warn("file check rejected symlink escape", "workspaceRoot", base, "file", relative, "resolved", real)
		return "", symlinkEscape{}
	}
	return real, nil
}

func realLocation(p string) string {
	if real, err := filepath.EvalSymlinks(p); err == nil {
		return real
	}
	parent := filepath.Dir(p)
	if parent == p {
		return p
	}
	return filepath.Join(realLocation(parent), filepath.Base(p))
}

type markdownFile struct {
	Path       string  `json:"path"`
	ModifiedAt float64 `json:"modifiedAt"`
}

const (
	maxMarkdownFiles = 2000
	maxWalkDepth     = 6
)

func listMarkdownFiles(dir string) []markdownFile {
	paths, err := markdownFromGit(dir)
	if err != nil {
		paths = markdownFromWalk(dir)
	}
	if len(paths) > maxMarkdownFiles {
		paths = paths[:maxMarkdownFiles]
	}
	out := []markdownFile{}
	for _, p := range paths {
		info, err := os.Stat(p)
		if err != nil || !info.Mode().IsRegular() {
			continue
		}
		out = append(out, markdownFile{Path: p, ModifiedAt: float64(info.ModTime().UnixNano()) / 1e6})
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].ModifiedAt > out[j].ModifiedAt })
	return out
}

func markdownFromGit(dir string) ([]string, error) {
	cmd := exec.Command("git", "ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", "*.md")
	cmd.Dir = dir
	out, err := cmd.Output()
	if err != nil {
		return nil, err
	}
	seen := map[string]bool{}
	var paths []string
	for _, rel := range strings.Split(string(out), "\x00") {
		if rel != "" && !seen[rel] {
			seen[rel] = true
			paths = append(paths, filepath.Join(dir, rel))
		}
	}
	return paths, nil
}

func markdownFromWalk(dir string) []string {
	var found []string
	var walk func(at string, depth int)
	walk = func(at string, depth int) {
		if depth > maxWalkDepth || len(found) >= maxMarkdownFiles {
			return
		}
		entries, _ := os.ReadDir(at)
		for _, e := range entries {
			if strings.HasPrefix(e.Name(), ".") || len(found) >= maxMarkdownFiles {
				continue
			}
			full := filepath.Join(at, e.Name())
			if e.IsDir() && e.Name() != "node_modules" {
				walk(full, depth+1)
			} else if e.Type().IsRegular() && strings.HasSuffix(strings.ToLower(e.Name()), ".md") {
				found = append(found, full)
			}
		}
	}
	walk(dir, 0)
	return found
}
