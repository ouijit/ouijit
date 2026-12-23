package github

import (
	"encoding/base64"
	"fmt"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"sync"

	"github.com/ouijit/ouijit/ouid-go/internal/diffnotes"
)

// A sandboxed agent writes the worktrees these run in, and each key names a
// program git would run.
var hardened = []string{"-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null",
	"-c", "protocol.ext.allow=never", "-c", "core.sshCommand=ssh"}

func git(dir string, args ...string) (string, error) {
	cmd := exec.Command("git", append(append([]string{}, hardened...), args...)...)
	cmd.Dir = dir
	out, err := cmd.Output()
	if err != nil {
		if ee, ok := err.(*exec.ExitError); ok && len(ee.Stderr) > 0 {
			return string(out), fmt.Errorf("%s", strings.TrimSpace(string(ee.Stderr)))
		}
		return string(out), err
	}
	return string(out), nil
}

type DiffLine struct {
	Type      string `json:"type"`
	Content   string `json:"content"`
	OldLineNo *int   `json:"oldLineNo,omitempty"`
	NewLineNo *int   `json:"newLineNo,omitempty"`
}

type DiffHunk struct {
	Header string     `json:"header"`
	Lines  []DiffLine `json:"lines"`
}

type FileDiff struct {
	Path   string     `json:"path"`
	Hunks  []DiffHunk `json:"hunks"`
	Binary bool       `json:"binary"`
}

type ChangedFile struct {
	Path      string `json:"path"`
	Status    string `json:"status"`
	OldPath   string `json:"oldPath,omitempty"`
	Additions int    `json:"additions"`
	Deletions int    `json:"deletions"`
}

var hunkHeader = regexp.MustCompile(`@@ -(\d+),?\d* \+(\d+),?\d* @@`)

func parseDiff(out string) []DiffHunk {
	hunks := []DiffHunk{}
	var current *DiffHunk
	oldLine, newLine := 0, 0
	num := func(n *int) *int { v := *n; *n++; return &v }
	for _, line := range strings.Split(out, "\n") {
		if strings.HasPrefix(line, "@@") {
			if m := hunkHeader.FindStringSubmatch(line); m != nil {
				hunks = append(hunks, DiffHunk{Header: line, Lines: []DiffLine{}})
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
			current.Lines = append(current.Lines, DiffLine{Type: "addition", Content: line[1:], NewLineNo: num(&newLine)})
		case strings.HasPrefix(line, "-") && !strings.HasPrefix(line, "---"):
			current.Lines = append(current.Lines, DiffLine{Type: "deletion", Content: line[1:], OldLineNo: num(&oldLine)})
		case strings.HasPrefix(line, " "):
			current.Lines = append(current.Lines, DiffLine{Type: "context", Content: line[1:], OldLineNo: num(&oldLine), NewLineNo: num(&newLine)})
		}
	}
	return hunks
}

var binaryDiff = regexp.MustCompile(`(?m)^Binary files .* differ$`)

func toFileDiff(path, out string) *FileDiff {
	if strings.TrimSpace(out) == "" {
		return nil
	}
	return &FileDiff{Path: path, Hunks: parseDiff(out), Binary: binaryDiff.MatchString(out) || strings.Contains(out, "GIT binary patch")}
}

func rangeFileDiff(project, base, head, file string, contextLines *int, oldPath string) *FileDiff {
	args := []string{"diff"}
	if contextLines != nil {
		args = append(args, fmt.Sprintf("-U%d", *contextLines))
	}
	args = append(args, base+"..."+head, "--", file)
	if oldPath != "" && oldPath != file {
		args = append(args, oldPath)
	}
	out, err := git(project, args...)
	if err != nil {
		return nil
	}
	return toFileDiff(file, out)
}

func rangeDiffFiles(project, base, head string) ([]ChangedFile, error) {
	out, err := git(project, "diff", "--raw", "--numstat", "-z", base+"..."+head)
	if err != nil {
		return nil, err
	}
	return parseRawNumstat(strings.TrimSpace(out)), nil
}

func parseRawNumstat(out string) []ChangedFile {
	tokens := strings.Split(out, "\x00")
	files := []ChangedFile{}
	type count struct{ add, del int }
	counts := map[string]count{}
	n := func(s string) int {
		v, _ := parseInt(s)
		return v
	}
	at := func(i int) string {
		if i < len(tokens) {
			return tokens[i]
		}
		return ""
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
		parts := strings.Split(token, "\t")
		target := strings.Join(parts[min(2, len(parts)):], "\t")
		if target == "" {
			i += 2
			target = at(i - 1)
		}
		counts[target] = count{n(parts[0]), n(at2(parts, 1))}
	}
	for i := range files {
		c := counts[files[i].Path]
		files[i].Additions, files[i].Deletions = c.add, c.del
	}
	return files
}

func at2(parts []string, i int) string {
	if i < len(parts) {
		return parts[i]
	}
	return ""
}

func resolveRef(project, rev string) string {
	out, err := git(project, "rev-parse", "--verify", rev+"^{commit}")
	if err != nil {
		return ""
	}
	return strings.TrimSpace(out)
}

// git's ref store is a filesystem, so these are siblings: a ref at
// refs/ouijit/pr/12 would block one at refs/ouijit/pr/12/base.
func prHeadRef(pr int) string { return fmt.Sprintf("refs/ouijit/pr/%d/head", pr) }
func prBaseRef(pr int) string { return fmt.Sprintf("refs/ouijit/pr/%d/base", pr) }

var (
	refsMu  sync.Mutex
	settled = map[string]*refsRun{}
)

type refsRun struct {
	done chan struct{}
	err  error
}

// ensurePrRefs fetches whichever of a pull request's two commits are missing,
// once per pair of SHAs, and pins both under refs/ouijit so gc keeps them.
func ensurePrRefs(project string, pr int, base, head string) error {
	key := fmt.Sprintf("%s %d %s %s", project, pr, base, head)
	refsMu.Lock()
	run, ok := settled[key]
	if !ok {
		run = &refsRun{done: make(chan struct{})}
		settled[key] = run
		go func() {
			run.err = fetchPrRefs(project, pr, base, head)
			if run.err != nil {
				refsMu.Lock()
				if settled[key] == run {
					delete(settled, key)
				}
				refsMu.Unlock()
			}
			close(run.done)
		}()
	}
	refsMu.Unlock()
	<-run.done
	return run.err
}

func fetchPrRefs(project string, pr int, base, head string) error {
	_, _ = git(project, "update-ref", "-d", fmt.Sprintf("refs/ouijit/pr/%d", pr))
	if resolveRef(project, head) == "" {
		if _, err := git(project, "fetch", "--no-tags", "--force", "origin", fmt.Sprintf("+refs/pull/%d/head:%s", pr, prHeadRef(pr))); err != nil {
			return fmt.Errorf("Could not fetch pull request #%d: %s", pr, err)
		}
		if resolveRef(project, head) == "" {
			return fmt.Errorf("Pull request #%d has moved since it was read — refresh it and try again.", pr)
		}
	}
	if resolveRef(project, base) == "" {
		if _, err := git(project, "fetch", "--no-tags", "--force", "origin", base); err != nil {
			return fmt.Errorf("%s", strings.TrimSpace(fmt.Sprintf("Could not fetch the base commit %s: %s", base[:min(7, len(base))], err)))
		}
	}
	_, _ = git(project, "update-ref", prHeadRef(pr), head)
	_, _ = git(project, "update-ref", prBaseRef(pr), base)
	if _, err := git(project, "merge-base", base, head); err != nil {
		if out, _ := git(project, "rev-parse", "--is-shallow-repository"); strings.TrimSpace(out) == "true" {
			_, _ = git(project, "fetch", "--deepen=250", "origin")
		}
		if _, err := git(project, "merge-base", base, head); err != nil {
			return fmt.Errorf("This clone does not contain enough history to diff the pull request. " +
				"Run `git fetch --unshallow` in the project and try again.")
		}
	}
	return nil
}

func prunePrRefs(project string, pr int) {
	prefix := fmt.Sprintf("%s %d ", project, pr)
	refsMu.Lock()
	for k := range settled {
		if strings.HasPrefix(k, prefix) {
			delete(settled, k)
		}
	}
	refsMu.Unlock()
	for _, ref := range []string{prHeadRef(pr), prBaseRef(pr), fmt.Sprintf("refs/ouijit/pr/%d", pr)} {
		_, _ = git(project, "update-ref", "-d", ref)
	}
}

// PrFileDiff is one file's hunks between a pull request's two commits, read from the local object store.
func PrFileDiff(project string, pr int, base, head, file string, contextLines *int, oldPath string) (*FileDiff, error) {
	if err := ensurePrRefs(project, pr, base, head); err != nil {
		return nil, nil
	}
	return rangeFileDiff(project, base, head, file, contextLines, oldPath), nil
}

type BlobContent struct {
	ByteSize int    `json:"byteSize"`
	Base64   string `json:"base64,omitempty"`
}

const maxInlineBlob = 12 * 1024 * 1024

func readBlob(project, rev, file string) *BlobContent {
	spec := rev + ":" + file
	out, err := git(project, "cat-file", "-s", spec)
	if err != nil {
		return nil
	}
	size, err := strconv.Atoi(strings.TrimSpace(out))
	if err != nil {
		return nil
	}
	if size > maxInlineBlob {
		return &BlobContent{ByteSize: size}
	}
	blob, err := git(project, "cat-file", "blob", spec)
	if err != nil {
		return &BlobContent{ByteSize: size}
	}
	return &BlobContent{ByteSize: size, Base64: base64.StdEncoding.EncodeToString([]byte(blob))}
}

// locate finds a snippet on one side of a diff: the base's numbers for LEFT,
// the head's for RIGHT, an addition only in the head and a deletion only in the base.
func locate(diff *FileDiff, side, snippet string, near int) (int, int, bool) {
	if diff == nil {
		return 0, 0, false
	}
	notOnSide, number := "deletion", func(l DiffLine) *int { return l.NewLineNo }
	if side == "LEFT" {
		notOnSide, number = "addition", func(l DiffLine) *int { return l.OldLineNo }
	}
	var hunks [][]diffnotes.AnchoredLine
	for _, h := range diff.Hunks {
		var lines []diffnotes.AnchoredLine
		for _, l := range h.Lines {
			if n := number(l); l.Type != notOnSide && n != nil {
				lines = append(lines, diffnotes.AnchoredLine{Line: *n, Content: l.Content})
			}
		}
		hunks = append(hunks, lines)
	}
	return diffnotes.LocateInHunks(hunks, snippet, near)
}

func ToFileDiff(path, out string) *FileDiff { return toFileDiff(path, out) }

func ParseRawNumstat(out string) []ChangedFile { return parseRawNumstat(out) }
