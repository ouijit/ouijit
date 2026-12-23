// Package gitdiff is git's diff output as the window reads it.
package gitdiff

import (
	"regexp"
	"strconv"
	"strings"
)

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

func ToFileDiff(path, out string) *FileDiff {
	if strings.TrimSpace(out) == "" {
		return nil
	}
	return &FileDiff{Path: path, Hunks: parseDiff(out), Binary: binaryDiff.MatchString(out) || strings.Contains(out, "GIT binary patch")}
}

func ParseRawNumstat(out string) []ChangedFile {
	tokens := strings.Split(out, "\x00")
	files := []ChangedFile{}
	type count struct{ add, del int }
	counts := map[string]count{}
	n := func(s string) int {
		v, _ := strconv.Atoi(s)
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
