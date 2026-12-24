package difflens

import (
	"bytes"
	"encoding/json"
	"github.com/ouijit/ouijit/ouid-go/internal/gitdiff"
	"strconv"
	"strings"
	"unicode/utf16"
)

type Slice struct {
	Path   string       `json:"path"`
	Ranges [][2]float64 `json:"ranges,omitempty"`
}

type Group struct {
	Title   string  `json:"title"`
	Summary *string `json:"summary,omitempty"`
	Slices  []Slice `json:"slices"`
}

// parseLensGroups keeps whatever of `{"groups":[…]}` is readable, and is nil
// when nothing is.
func parseLensGroups(raw any) []Group {
	obj, _ := raw.(map[string]any)
	list, _ := obj["groups"].([]any)
	var clean []Group
	for _, g := range list {
		group, _ := g.(map[string]any)
		title, okTitle := group["title"].(string)
		slices, okSlices := group["slices"].([]any)
		if !okTitle || !okSlices {
			continue
		}
		var kept []Slice
		for _, s := range slices {
			slice, _ := s.(map[string]any)
			path, _ := slice["path"].(string)
			if path == "" {
				continue
			}
			out := Slice{Path: path}
			if ranges, ok := slice["ranges"].([]any); ok {
				for _, r := range ranges {
					pair, _ := r.([]any)
					if len(pair) != 2 {
						continue
					}
					a, okA := pair[0].(float64)
					b, okB := pair[1].(float64)
					if !okA || !okB {
						continue
					}
					out.Ranges = append(out.Ranges, [2]float64{min(a, b), max(a, b)})
				}
			}
			kept = append(kept, out)
		}
		if len(kept) == 0 {
			continue
		}
		out := Group{Title: title, Slices: kept}
		if summary, ok := group["summary"].(string); ok {
			out.Summary = &summary
		}
		clean = append(clean, out)
	}
	return clean
}

func parseLens(body string) []Group {
	var raw any
	if json.Unmarshal([]byte(body), &raw) != nil {
		return nil
	}
	return parseLensGroups(raw)
}

// jsJSON is JSON as JavaScript's JSON.stringify writes it, since the renderer
// hashes that to name a lens's parts.
func jsJSON(v any) string {
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(v)
	s := strings.TrimSuffix(b.String(), "\n")
	return strings.NewReplacer(`\u2028`, "\u2028", `\u2029`, "\u2029").Replace(s)
}

// writingOf names one writing of a lens; folds under its parts are keyed by
// it, so a rewritten lens comes up unfolded. The renderer computes the same.
func writingOf(groups []Group) string {
	low, high := uint32(0x811c9dc5), uint32(0xc2b2ae35)
	for _, c := range utf16.Encode([]rune(jsJSON(groups))) {
		low = (low ^ uint32(c)) * 0x01000193
		high = (high ^ uint32(c)) * 0x85ebca6b
	}
	return strconv.FormatUint(uint64(low), 36) + strconv.FormatUint(uint64(high), 36)
}

func writingOfPart(id string) string {
	before, _, _ := strings.Cut(id, ":")
	return before
}

func hunkSpan(h gitdiff.DiffHunk) (int, int, bool) {
	low, high, found := 0, 0, false
	for _, line := range h.Lines {
		if line.NewLineNo == nil {
			continue
		}
		n := *line.NewLineNo
		if !found || n < low {
			low = n
		}
		if !found || n > high {
			high = n
		}
		found = true
	}
	return low, high, found
}
