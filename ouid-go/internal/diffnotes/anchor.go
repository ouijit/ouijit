package diffnotes

import (
	"strings"
)

// Anchor is where a comment was written: the lines as they read then, and
// which side of the diff they are on. A LEFT anchor is about lines that are
// gone, so it holds while they stay gone.
type Anchor struct {
	Side      string
	StartLine int
	Line      int
	Snippet   *string
}

type Verdict struct {
	Kind      string // "keep", "move" or "drop"
	StartLine int
	Line      int
}

// FindSnippet is where snippet sits in haystack, 1-based, or 0. Lines compare
// trimmed; ties go to the occurrence nearest near.
func FindSnippet(haystack, snippet []string, near int) int {
	if len(snippet) == 0 || len(snippet) > len(haystack) {
		return 0
	}
	wanted := make([]string, len(snippet))
	for i, l := range snippet {
		wanted[i] = trimJS(l)
	}
	best := 0
	for i := 0; i <= len(haystack)-len(wanted); i++ {
		matched := true
		for j := range wanted {
			if trimJS(haystack[i+j]) != wanted[j] {
				matched = false
				break
			}
		}
		if !matched {
			continue
		}
		line := i + 1
		if best == 0 || abs(line-near) < abs(best-near) {
			best = line
		}
	}
	return best
}

// AnchoredLine is a line on one side of a diff, with the number it carries there.
type AnchoredLine struct {
	Line    int
	Content string
}

// LocateInHunks searches hunk by hunk: numbers are contiguous only within one.
func LocateInHunks(hunks [][]AnchoredLine, snippet string, near int) (startLine, line int, ok bool) {
	wanted := strings.Split(snippet, "\n")
	for _, hunk := range hunks {
		contents := make([]string, len(hunk))
		for i, l := range hunk {
			contents[i] = l.Content
		}
		at := FindSnippet(contents, wanted, 1)
		if at == 0 {
			continue
		}
		s, e := hunk[at-1].Line, hunk[at+len(wanted)-2].Line
		if !ok || abs(s-near) < abs(startLine-near) {
			startLine, line, ok = s, e, true
		}
	}
	return
}

// Judge says what has become of an anchor given the file now; nil lines is a
// file that is gone. No snippet is never dropped: there is no evidence either way.
func Judge(a Anchor, fileLines []string) Verdict {
	if a.Snippet == nil {
		return Verdict{Kind: "keep"}
	}
	snippet := strings.Split(*a.Snippet, "\n")
	if fileLines == nil {
		return Verdict{Kind: "drop"}
	}
	found := FindSnippet(fileLines, snippet, a.StartLine)
	if a.Side == "LEFT" {
		if found == 0 {
			return Verdict{Kind: "keep"}
		}
		return Verdict{Kind: "drop"}
	}
	if found == 0 {
		return Verdict{Kind: "drop"}
	}
	line := found + len(snippet) - 1
	if found == a.StartLine && line == a.Line {
		return Verdict{Kind: "keep"}
	}
	return Verdict{Kind: "move", StartLine: found, Line: line}
}

func trimJS(s string) string {
	return strings.TrimFunc(s, isJSSpace)
}

func isJSSpace(r rune) bool {
	switch r {
	case ' ', '\t', '\n', '\v', '\f', '\r', 0xa0, 0x1680, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff:
		return true
	}
	return r >= 0x2000 && r <= 0x200a
}

func abs(n int) int {
	if n < 0 {
		return -n
	}
	return n
}
