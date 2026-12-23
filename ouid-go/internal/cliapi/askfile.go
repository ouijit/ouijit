package cliapi

import (
	"bytes"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/paths"
)

const (
	maxShownFile  = 32_768
	maxCopiedFile = 10 * 1024 * 1024
	snapshotDays  = 7
)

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

// relativeWithin is file relative to root through any symlink: "" for root
// itself, and ok false outside it.
func relativeWithin(root, file string) (string, bool) {
	rel, err := filepath.Rel(realLocation(root), realLocation(file))
	if err != nil || rel == ".." || strings.HasPrefix(rel, "../") || filepath.IsAbs(rel) {
		return "", false
	}
	if rel == "." {
		rel = ""
	}
	return rel, true
}

func readStart(file string) (size int64, head string, binary bool, ok bool) {
	st, err := os.Stat(file)
	if err != nil || !st.Mode().IsRegular() {
		return 0, "", false, false
	}
	f, err := os.Open(file)
	if err != nil {
		return 0, "", false, false
	}
	defer f.Close()
	buf := make([]byte, min(st.Size(), maxShownFile))
	n, _ := io.ReadFull(f, buf)
	buf = buf[:n]
	if bytes.IndexByte(buf, 0) >= 0 {
		return st.Size(), "", true, true
	}
	return st.Size(), string(buf), false, true
}

// snapshot copies the file where a sandbox cannot write, so what runs is what the user read.
func snapshot(file string) (string, error) {
	root := filepath.Join(paths.UserData(), "ask-runs")
	cutoff := time.Now().Add(-snapshotDays * 24 * time.Hour)
	entries, _ := os.ReadDir(root)
	for _, e := range entries {
		dir := filepath.Join(root, e.Name())
		if info, err := os.Stat(dir); err == nil && info.ModTime().Before(cutoff) {
			_ = os.RemoveAll(dir)
		}
	}
	dir := filepath.Join(root, newID())
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", err
	}
	copied := filepath.Join(dir, filepath.Base(file))
	data, err := os.ReadFile(file)
	if err != nil {
		return "", err
	}
	st, _ := os.Stat(file)
	if err := os.WriteFile(copied, data, 0o600); err != nil {
		return "", err
	}
	return copied, os.Chmod(copied, st.Mode().Perm())
}

var whitespaceRun = regexp.MustCompile(`\s+`)

// splitKeepingSpace splits as JS's split(/(\s+)/) does: words and the runs between them.
func splitKeepingSpace(s string) []string {
	var out []string
	last := 0
	for _, loc := range whitespaceRun.FindAllStringIndex(s, -1) {
		out = append(out, s[last:loc[0]], s[loc[0]:loc[1]])
		last = loc[1]
	}
	return append(out, s[last:])
}

// fileItRuns is the script a command runs, wherever in the command it is
// named, read so the user sees what they approve. Only files where a
// sandboxed agent writes are shown: its worktree and the temp folders.
func fileItRuns(command, cwd string) (*AskFile, string) {
	roots := []string{cwd, os.TempDir(), "/tmp"}
	tokens := splitKeepingSpace(command)
	for i, token := range tokens {
		word := unquoteEnds(token)
		if strings.TrimSpace(word) == "" || strings.HasPrefix(word, "-") {
			continue
		}
		file := word
		if !filepath.IsAbs(file) {
			file = filepath.Join(cwd, word)
		}
		file = filepath.Clean(file)
		within := false
		for _, root := range roots {
			if rel, ok := relativeWithin(root, file); ok && rel != "" {
				within = true
				break
			}
		}
		if !within {
			continue
		}
		size, head, binary, ok := readStart(file)
		if !ok {
			continue
		}
		shown := file
		if rel, ok := relativeWithin(cwd, file); ok && rel != "" {
			shown = rel
		}
		seen := &AskFile{Path: shown, Contents: head, Size: size, Binary: binary, Cut: !binary && size > maxShownFile}
		if size > maxCopiedFile {
			seen.Uncopied = true
			return seen, ""
		}
		copied, err := snapshot(file)
		if err != nil {
			return seen, ""
		}
		var before []string
		for _, t := range tokens[:i] {
			if strings.TrimSpace(t) != "" {
				before = append(before, t)
			}
		}
		swapped := ""
		if !binary {
			swapped = asItself(before, head, copied, file)
		}
		if swapped == "" {
			swapped = shellJoin([]string{copied})
		}
		var b strings.Builder
		for _, t := range tokens {
			if t == token {
				b.WriteString(swapped)
			} else {
				b.WriteString(t)
			}
		}
		return seen, b.String()
	}
	return nil, ""
}

func unquoteEnds(token string) string {
	if strings.HasPrefix(token, "'") || strings.HasPrefix(token, `"`) {
		token = token[1:]
	}
	if strings.HasSuffix(token, "'") || strings.HasSuffix(token, `"`) {
		token = token[:len(token)-1]
	}
	return token
}

var (
	shells        = map[string]bool{"sh": true, "bash": true, "zsh": true}
	commandStarts = map[string]bool{"&&": true, "||": true, ";": true, "|": true}
	shellFlags    = regexp.MustCompile(`^-[aefhuvx]+$`)
	plainPath     = regexp.MustCompile("^[^'\"$`\\\\\n]+$")
)

// asItself is the script's shell reading the copy, with $0 the original's
// path: a script that finds its repo through $0 would otherwise find the copy's folder.
func asItself(before []string, head, copied, original string) string {
	if !plainPath.MatchString(copied) {
		return ""
	}
	var shell []string
	if len(before) > 0 && shells[filepath.Base(before[len(before)-1])] {
		shell = []string{}
	} else if len(before) == 0 || commandStarts[before[len(before)-1]] {
		shell = shebangShell(head)
	}
	if shell == nil {
		return ""
	}
	return shellJoin(append(shell, "-c", `eval "$(/bin/cat "`+copied+`")"`, original))
}

var shebang = regexp.MustCompile(`^#!(.*)`)

func shebangShell(head string) []string {
	m := shebang.FindStringSubmatch(head)
	if m == nil || strings.TrimSpace(m[1]) == "" {
		return nil
	}
	fields := strings.Fields(m[1])
	interpreter, args := fields[0], fields[1:]
	if filepath.Base(interpreter) == "env" {
		if len(args) == 1 && shells[args[0]] {
			return fields
		}
		return nil
	}
	if !shells[filepath.Base(interpreter)] {
		return nil
	}
	for _, a := range args {
		if !shellFlags.MatchString(a) {
			return nil
		}
	}
	return fields
}
