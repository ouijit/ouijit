package difflens

import (
	"bytes"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
)

const maxDiffFiles = 300

type ChangedFile struct {
	Path      string `json:"path"`
	Status    string `json:"status"`
	OldPath   string `json:"oldPath,omitempty"`
	Additions int    `json:"additions"`
	Deletions int    `json:"deletions"`
}

type DiffLine struct {
	Type      string
	Content   string
	OldLineNo *int
	NewLineNo *int
}

type DiffHunk struct {
	Header string
	Lines  []DiffLine
}

type FileDiff struct {
	Path   string
	Hunks  []DiffHunk
	Binary bool
}

// A sandboxed agent writes the worktrees these run in, and each key names a
// program git would run.
var hardened = []string{"-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null",
	"-c", "protocol.ext.allow=never", "-c", "core.sshCommand=ssh"}

// git returns stdout even when git exits non-zero: `diff --no-index` exits 1
// to say the two sides differ.
func git(dir string, args ...string) (string, error) {
	cmd := exec.Command("git", append(append([]string{}, hardened...), args...)...)
	cmd.Dir = dir
	var stdout, stderr bytes.Buffer
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	if err := cmd.Run(); err != nil {
		return stdout.String(), fmt.Errorf("git %s: %s", strings.Join(args, " "), strings.TrimSpace(stderr.String()))
	}
	return stdout.String(), nil
}

func gitTrim(dir string, args ...string) (string, error) {
	out, err := git(dir, args...)
	return strings.TrimSpace(out), err
}

func mainBranch(dir string) string {
	out, err := git(dir, "branch", "--list", "main", "master")
	if err != nil {
		return "main"
	}
	hasMaster := false
	for _, line := range strings.Split(out, "\n") {
		switch strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(line), "*")) {
		case "main":
			return "main"
		case "master":
			hasMaster = true
		}
	}
	if hasMaster {
		return "master"
	}
	return "main"
}

// filesInDiff is everything between base (the main branch when empty) and the
// working tree, untracked files last, capped at what a pane renders.
// `--merge-base`, so commits landed on the base since are not shown inverted.
func filesInDiff(worktree, base string) []ChangedFile {
	if base == "" {
		base = mainBranch(worktree)
	}
	if _, err := git(worktree, "rev-parse", "--abbrev-ref", "HEAD"); err != nil {
		return []ChangedFile{}
	}
	files := []ChangedFile{}
	if out, err := gitTrim(worktree, "diff", "--raw", "--numstat", "-z", "--merge-base", base); err == nil {
		files = parseRawNumstat(out)
	}
	if out, err := gitTrim(worktree, "ls-files", "-z", "--others", "--exclude-standard"); err == nil {
		for _, p := range strings.Split(out, "\x00") {
			if p != "" {
				files = append(files, countUntracked(worktree, p))
			}
		}
	}
	return files[:min(len(files), maxDiffFiles)]
}

func parseRawNumstat(out string) []ChangedFile {
	tokens := strings.Split(out, "\x00")
	at := func(i int) string {
		if i < len(tokens) {
			return tokens[i]
		}
		return ""
	}
	files := []ChangedFile{}
	type count struct{ add, del int }
	counts := map[string]count{}
	n := func(s string) int {
		v, _ := strconv.Atoi(s)
		return v
	}
	for i := 0; i < len(tokens); {
		token := tokens[i]
		i++
		if token == "" {
			continue
		}
		if strings.HasPrefix(token, ":") {
			status := token[strings.LastIndex(token, " ")+1:][:1]
			if status == "R" || status == "C" {
				files = append(files, ChangedFile{Path: at(i + 1), Status: "R", OldPath: at(i)})
				i += 2
			} else {
				files = append(files, ChangedFile{Path: at(i), Status: status})
				i++
			}
			continue
		}
		parts := strings.SplitN(token, "\t", 3)
		target := ""
		if len(parts) == 3 {
			target = parts[2]
		}
		if target == "" {
			i += 2
			target = at(i - 1)
		}
		del := ""
		if len(parts) > 1 {
			del = parts[1]
		}
		counts[target] = count{n(parts[0]), n(del)}
	}
	for i := range files {
		c := counts[files[i].Path]
		files[i].Additions, files[i].Deletions = c.add, c.del
	}
	return files
}

// countUntracked counts the lines an untracked file would add without a git
// process per file; a binary file, or one past 2 MB, reports none.
func countUntracked(worktree, rel string) ChangedFile {
	file := ChangedFile{Path: rel, Status: "?"}
	full := filepath.Join(worktree, rel)
	info, err := os.Stat(full)
	if err != nil || !info.Mode().IsRegular() || info.Size() > 2*1024*1024 {
		return file
	}
	body, err := os.ReadFile(full)
	if err != nil || bytes.IndexByte(body[:min(len(body), 8000)], 0) >= 0 {
		return file
	}
	file.Additions = bytes.Count(body, []byte{'\n'})
	if len(body) > 0 && body[len(body)-1] != '\n' {
		file.Additions++
	}
	return file
}

var hunkHeader = regexp.MustCompile(`@@ -(\d+),?\d* \+(\d+),?\d* @@`)

func parseDiff(out string) []DiffHunk {
	hunks := []DiffHunk{}
	var current *DiffHunk
	oldLine, newLine := 0, 0
	next := func(n *int) *int { v := *n; *n++; return &v }
	for _, line := range strings.Split(out, "\n") {
		if strings.HasPrefix(line, "@@") {
			if m := hunkHeader.FindStringSubmatch(line); m != nil {
				hunks = append(hunks, DiffHunk{Header: line})
				current = &hunks[len(hunks)-1]
				oldLine, _ = strconv.Atoi(m[1])
				newLine, _ = strconv.Atoi(m[2])
			}
			continue
		}
		if current == nil {
			continue
		}
		switch {
		case strings.HasPrefix(line, "+") && !strings.HasPrefix(line, "+++"):
			current.Lines = append(current.Lines, DiffLine{Type: "addition", Content: line[1:], NewLineNo: next(&newLine)})
		case strings.HasPrefix(line, "-") && !strings.HasPrefix(line, "---"):
			current.Lines = append(current.Lines, DiffLine{Type: "deletion", Content: line[1:], OldLineNo: next(&oldLine)})
		case strings.HasPrefix(line, " "):
			current.Lines = append(current.Lines, DiffLine{Type: "context", Content: line[1:], OldLineNo: next(&oldLine), NewLineNo: next(&newLine)})
		}
	}
	return hunks
}

var binaryDiff = regexp.MustCompile(`(?m)^Binary files .* differ$`)

func readFileDiff(dir, path string, quiet bool, args ...string) *FileDiff {
	out, err := git(dir, append([]string{"diff"}, args...)...)
	if err != nil && !quiet {
		return nil
	}
	if strings.TrimSpace(out) == "" {
		return nil
	}
	return &FileDiff{Path: path, Hunks: parseDiff(out), Binary: binaryDiff.MatchString(out) || strings.Contains(out, "GIT binary patch")}
}

// fileDiff reads a file the way the pane does: against base under the same
// `--merge-base` comparison as its listing, or whole where it is untracked
// and so in no revision.
func fileDiff(worktree string, base *string, file ChangedFile) *FileDiff {
	if base != nil && *base != "" && file.Status != "?" {
		args := []string{"--merge-base", *base, "--", file.Path}
		if file.OldPath != "" && file.OldPath != file.Path {
			args = append(args, file.OldPath)
		}
		return readFileDiff(worktree, file.Path, false, args...)
	}
	if file.Status == "?" {
		return readFileDiff(worktree, file.Path, true, "--no-index", "/dev/null", file.Path)
	}
	return readFileDiff(worktree, file.Path, false, "HEAD", "--", file.Path)
}

// branchDiffPin is the merge base and head as SHAs, which move where branch
// names stay put.
func branchDiffPin(dir, rev, target string) string {
	if target == "" {
		target = mainBranch(dir)
	}
	mergeBase, err := gitTrim(dir, "merge-base", target, rev)
	if err != nil || mergeBase == "" {
		return ""
	}
	head, err := gitTrim(dir, "rev-parse", rev)
	if err != nil || head == "" {
		return ""
	}
	return mergeBase + ".." + head
}
