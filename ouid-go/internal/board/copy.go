package board

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

const (
	copyConcurrency  = 8
	baseFetchTimeout = 5 * time.Second
)

var timeAfter = time.After

func ignoredFiles(project string) []string {
	out, err := git(project, "ls-files", "--others", "--ignored", "--exclude-standard", "--directory")
	if err != nil {
		log.Warn("failed to list gitignored files", "error", err.Error())
		return nil
	}
	var items []string
	for _, line := range strings.Split(out, "\n") {
		if strings.TrimSpace(line) != "" {
			items = append(items, line)
		}
	}
	return items
}

func within(base, target string) bool {
	return target == base || strings.HasPrefix(target, base+string(filepath.Separator))
}

// copyIgnoredFiles brings the project's gitignored files into a new worktree
// (secrets, local config, dependencies), as copy-on-write clones where the
// filesystem has them.
func copyIgnoredFiles(project, worktree string) {
	items := ignoredFiles(project)
	if len(items) == 0 {
		return
	}
	src, _ := filepath.Abs(project)
	dst, _ := filepath.Abs(worktree)
	jobs := make(chan string)
	var wg sync.WaitGroup
	for range min(copyConcurrency, len(items)) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for item := range jobs {
				copyItem(src, dst, item)
			}
		}()
	}
	for _, item := range items {
		jobs <- item
	}
	close(jobs)
	wg.Wait()
}

func copyItem(src, dst, item string) {
	clean := strings.TrimSuffix(item, "/")
	if clean == "" {
		return
	}
	from := filepath.Join(src, clean)
	to := filepath.Join(dst, clean)
	if !within(src, from) || !within(dst, to) {
		log.Warn("skipping suspicious path", "path", clean)
		return
	}
	info, err := os.Lstat(from)
	if err != nil || info.Mode()&os.ModeSymlink != 0 {
		return
	}
	if err := os.MkdirAll(filepath.Dir(to), 0o755); err != nil {
		return
	}
	if clone(from, to) {
		return
	}
	flags := "-Pp"
	if info.IsDir() {
		_ = os.RemoveAll(to)
		flags = "-RPp"
	}
	args := []string{flags + "c", from, to}
	if runtime.GOOS != "darwin" {
		args = []string{flags, "--reflink=auto", from, to}
	}
	if out, err := exec.Command("cp", args...).CombinedOutput(); err != nil {
		log.Warn("failed to copy item", "path", clean, "error", strings.TrimSpace(string(out)))
	}
}
