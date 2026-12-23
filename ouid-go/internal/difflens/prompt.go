package difflens

import (
	"fmt"
	"github.com/ouijit/ouijit/ouid-go/internal/gitdiff"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf16"

	"github.com/ouijit/ouijit/ouid-go/internal/analysis"
)

// Lengths here are JavaScript string lengths, UTF-16 units, so a prompt is cut
// where today's server cuts it.
const (
	promptBudget = 120_000
	maxHunkChars = 6_000
	maxBodyChars = 4_000
	hotspotScore = 0.6
)

type Description struct {
	Lead    string
	Heading string
	Body    string
}

func u16len(s string) int { return len(utf16.Encode([]rune(s))) }

func u16cut(s string, n int) string { return string(utf16.Decode(utf16.Encode([]rune(s))[:n])) }

func truncate(text string, limit int) string {
	if u16len(text) > limit {
		return u16cut(text, limit) + "\n… truncated"
	}
	return text
}

var hunkContextRe = regexp.MustCompile(`^@@[^@]*@@\s*(.*)$`)

func hunkContext(header string) string {
	if m := hunkContextRe.FindStringSubmatch(header); m != nil {
		return strings.TrimSpace(m[1])
	}
	return ""
}

func hunkBody(h gitdiff.DiffHunk) string {
	lines := make([]string, len(h.Lines))
	for i, line := range h.Lines {
		mark := " "
		switch line.Type {
		case "addition":
			mark = "+"
		case "deletion":
			mark = "-"
		}
		lines[i] = mark + line.Content
	}
	body := strings.Join(lines, "\n")
	if u16len(body) > maxHunkChars {
		return u16cut(body, maxHunkChars) + "\n… hunk truncated"
	}
	return body
}

// skeleton lists every file and hunk, never trimmed: a grouping never told a
// file exists can only leave it out.
func skeleton(files []gitdiff.ChangedFile, diffs map[string]*gitdiff.FileDiff) string {
	var out []string
	for _, file := range files {
		diff := diffs[file.Path]
		rename := ""
		if file.OldPath != "" {
			rename = " (renamed from " + file.OldPath + ")"
		}
		out = append(out, fmt.Sprintf("%s — %s, +%d -%d%s", file.Path, file.Status, file.Additions, file.Deletions, rename))
		if diff == nil {
			out = append(out, "  (diff unavailable)")
			continue
		}
		if diff.Binary {
			out = append(out, "  (binary)")
			continue
		}
		for index, hunk := range diff.Hunks {
			where := "no lines in the new file"
			if low, high, ok := hunkSpan(hunk); ok {
				where = fmt.Sprintf("lines %d-%d", low, high)
			}
			if context := hunkContext(hunk.Header); context != "" {
				where += " — " + context
			}
			out = append(out, fmt.Sprintf("  [%d] %s", index, where))
		}
	}
	return strings.Join(out, "\n")
}

func bodies(files []gitdiff.ChangedFile, diffs map[string]*gitdiff.FileDiff, budget int) (string, int) {
	var out []string
	used, omitted := 0, 0
	for _, file := range files {
		diff := diffs[file.Path]
		if diff == nil || diff.Binary || len(diff.Hunks) == 0 {
			continue
		}
		for index, hunk := range diff.Hunks {
			span := ""
			if low, high, ok := hunkSpan(hunk); ok {
				span = fmt.Sprintf(" lines %d-%d", low, high)
			}
			heading := fmt.Sprintf("\n--- %s [%d]%s ---\n", file.Path, index, span)
			body := hunkBody(hunk)
			size := u16len(heading) + u16len(body)
			if used+size > budget {
				omitted++
				continue
			}
			out = append(out, heading+body)
			used += size
		}
	}
	return strings.Join(out, "\n"), omitted
}

func hotspots(files []gitdiff.ChangedFile, signals *analysis.Signals) string {
	if signals == nil {
		return ""
	}
	var lines []string
	for _, file := range files {
		a, ok := signals.ByPath[file.Path]
		if !ok {
			continue
		}
		var notes []string
		if a.Signal.Score.Score >= hotspotScore {
			notes = append(notes, fmt.Sprintf("changed often and deeply nested (%d commits)", a.Signal.Commits))
		}
		if a.Signal.Trend.Direction == "rising" {
			notes = append(notes, "changing more lately than it used to")
		}
		if len(a.Missing) > 0 {
			paths := make([]string, len(a.Missing))
			for i, p := range a.Missing {
				paths[i] = p.Path
			}
			notes = append(notes, "usually changes with "+strings.Join(paths, ", ")+", absent here")
		}
		if len(notes) > 0 {
			lines = append(lines, file.Path+" — "+strings.Join(notes, "; "))
		}
	}
	if len(lines) == 0 {
		return ""
	}
	return strings.Join(append([]string{"# What the history says", ""}, lines...), "\n")
}

const groupingGuide = `# What makes a good grouping

You are grouping this for someone who reviews all day and cannot give every
file the same attention.

- Lead with the part the rest follows from — the decision, the contract, the
  schema. If they read one part, that is the one.
- One idea per part. A part a reviewer has to hold two things in mind for is
  two parts.
- Mechanical work goes last: renames, generated files, formatting, churn that
  follows from a decision made elsewhere.
- Three to six parts for an ordinary change. Fewer says nothing; more is a file
  list with headings on it. Go past six only when the change really is that big.
- A title names the part, it does not describe it — "The link mark", not "Link
  mark renders target/rel". What it does is the summary's job. It is shown in a
  narrow column, so keep it under about 35 characters.`

const outputContract = `# The grouping

- "ranges" are new-file line numbers, matching the line spans listed above.
- A range that touches a hunk claims the whole hunk, so approximate ranges are fine.
- Use null for "ranges" to claim an entire file, and null for "summary" to leave it unsaid.
- Every group needs a title and at least one slice.
- Only use paths from the list above. Invented paths are dropped.
- A file that belongs with nothing is better left out than gathered into a group
  of odds and ends. Whatever no group claims is shown at the end under its own
  heading.`

// count is a number as en-US toLocaleString writes it, and its noun.
func count(n int, noun string) string {
	digits := strconv.Itoa(n)
	var b strings.Builder
	for i, d := range digits {
		if i > 0 && (len(digits)-i)%3 == 0 {
			b.WriteByte(',')
		}
		b.WriteRune(d)
	}
	if n != 1 {
		noun += "s"
	}
	return b.String() + " " + noun
}

// buildPrompt never trims the skeleton or the framing; hunk bodies take what
// budget is left, so a very large change drops from its code to its shape.
func buildPrompt(subject Description, files []gitdiff.ChangedFile, diffs map[string]*gitdiff.FileDiff, instruction string, signals *analysis.Signals) (string, int) {
	structure := skeleton(files, diffs)
	callouts := hotspots(files, signals)
	remaining := max(0, promptBudget-u16len(structure)-u16len(callouts)-u16len(instruction)-
		u16len(groupingGuide)-u16len(outputContract)-2_000)
	hunks, omitted := bodies(files, diffs, remaining)

	body := "(no description)"
	if subject.Body != "" {
		body = truncate(subject.Body, maxBodyChars)
	}
	parts := []string{subject.Lead, "", subject.Heading, "", body, "", fmt.Sprintf("# Files changed (%d)", len(files)), "", structure, ""}
	if callouts != "" {
		parts = append(parts, callouts, "")
	}
	code := "# Code"
	if omitted > 0 {
		code = fmt.Sprintf("# Code\n\nThe change is large, so %s below the budget are listed above but not quoted here. Group them from their line spans and enclosing declarations.", count(omitted, "hunk"))
	}
	parts = append(parts, code, "", hunks, "", groupingGuide, "", "# How to group it", "", instruction, "", outputContract)
	return strings.Join(parts, "\n"), omitted
}
