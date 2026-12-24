package analysis

import (
	"fmt"
	"github.com/ouijit/ouijit/ouid-go/internal/gitops"
	"math"
	"regexp"
	"sort"
	"strings"
)

type logChange struct {
	path, oldPath  string
	added, deleted int
}

type logCommit struct {
	at          int64
	email, name string
	files       []logChange
}

// readLog is oldest first, merges left out (their numstat repeats the commits
// they merge). `--since` cuts on committer date, so commits whose author month
// falls outside the window are dropped here: a commit that counts has to plot.
func readLog(project, rng string) ([]logCommit, error) {
	out, err := gitops.Git(project, "log", rng, "--no-merges", "--numstat", "--find-renames",
		fmt.Sprintf("--since=%d months ago", windowMonths), "--max-count=5000", "--format=%x01%H%x02%at%x02%aE%x02%aN")
	if err != nil {
		return nil, err
	}
	commits := parseLog(strings.TrimSpace(out))
	newest := thisMonth()
	oldest := newest - (windowMonths - 1)
	kept := []logCommit{}
	for i := len(commits) - 1; i >= 0; i-- {
		if m := monthIndex(commits[i].at); m >= oldest && m <= newest {
			kept = append(kept, commits[i])
		}
	}
	return kept, nil
}

func parseLog(out string) []logCommit {
	var commits []logCommit
	for _, record := range strings.Split(out, "\x01") {
		if strings.TrimSpace(record) == "" {
			continue
		}
		lines := strings.Split(record, "\n")
		fields := strings.Split(lines[0], "\x02")
		if fields[0] == "" {
			continue
		}
		field := func(i int) string {
			if i < len(fields) {
				return fields[i]
			}
			return ""
		}
		var files []logChange
		for _, line := range lines[1:] {
			parts := strings.Split(line, "\t")
			if len(parts) < 3 {
				continue
			}
			path, old := parseRenamePath(strings.Join(parts[2:], "\t"))
			files = append(files, logChange{path: path, oldPath: old, added: leadingInt(parts[0]), deleted: leadingInt(parts[1])})
		}
		commits = append(commits, logCommit{at: int64(leadingInt(field(1))), email: field(2), name: field(3), files: files})
	}
	return commits
}

// leadingInt reads as JavaScript's parseInt(s, 10) || 0 does; numstat's `-`
// for a binary file is zero.
func leadingInt(s string) int {
	s = strings.TrimLeft(s, " \t\n")
	n, i, neg := 0, 0, false
	if i < len(s) && (s[i] == '-' || s[i] == '+') {
		neg = s[i] == '-'
		i++
	}
	for ; i < len(s) && s[i] >= '0' && s[i] <= '9'; i++ {
		n = n*10 + int(s[i]-'0')
	}
	if neg {
		return -n
	}
	return n
}

var bracedRename = regexp.MustCompile(`^(.*)\{(.*) => (.*)\}(.*)$`)

// parseRenamePath reads numstat's `old => new` and `src/{a => b}/f.ts`, where
// an empty side leaves a doubled slash.
func parseRenamePath(raw string) (path, oldPath string) {
	if m := bracedRename.FindStringSubmatch(raw); m != nil {
		return strings.Replace(m[1]+m[3]+m[4], "//", "/", 1), strings.Replace(m[1]+m[2]+m[4], "//", "/", 1)
	}
	if before, after, ok := strings.Cut(raw, " => "); ok {
		return after, before
	}
	return raw, ""
}

type Complexity struct {
	Loc         int `json:"loc"`
	IndentTotal int `json:"indentTotal"`
	IndentMax   int `json:"indentMax"`
}

// complexityOf is Tornhill's language-neutral proxy: how deeply the code
// nests, read from leading whitespace alone.
func complexityOf(text string) Complexity {
	var c Complexity
	for _, line := range strings.Split(text, "\n") {
		spaces, i := 0, 0
		for ; i < len(line); i++ {
			if line[i] == ' ' {
				spaces++
			} else if line[i] == '\t' {
				spaces += 4
			} else {
				break
			}
		}
		if i == len(line) || line[i] == '\r' {
			continue
		}
		c.Loc++
		depth := spaces / 4
		c.IndentTotal += depth
		c.IndentMax = max(c.IndentMax, depth)
	}
	return c
}

type Score struct {
	Score    float64  `json:"score"`
	Tier     string   `json:"tier"`
	FreqRank float64  `json:"freqRank"`
	CxRank   *float64 `json:"cxRank"`
}

type ranked struct {
	key   string
	value int
}

// scoreFiles is the geometric mean of a file's percentile rank for change
// frequency and for complexity; a file never read for complexity stays quiet.
func scoreFiles(m *model, complexity *omap[Complexity]) *omap[Score] {
	var freq, cx []ranked
	m.files.each(func(p string, s *fileStats) { freq = append(freq, ranked{p, s.commits}) })
	complexity.each(func(p string, c Complexity) { cx = append(cx, ranked{p, c.IndentTotal}) })
	freqRank, cxRank := percentileRanks(freq), percentileRanks(cx)

	scores := newOmap[Score]()
	m.files.each(func(p string, stats *fileStats) {
		fr := freqRank[p]
		s := Score{Tier: "quiet", FreqRank: fr}
		if cr, ok := cxRank[p]; ok {
			s.CxRank = &cr
			s.Score = math.Sqrt(fr * cr)
		}
		if s.Score >= 0.85 && stats.commits >= 5 {
			s.Tier = "hot"
		} else if s.Score >= 0.65 && stats.commits >= 3 {
			s.Tier = "warm"
		}
		scores.set(p, s)
	})
	return scores
}

// percentileRanks are mid-rank, 0..1: ties share the middle of their group.
func percentileRanks(entries []ranked) map[string]float64 {
	ranks := map[string]float64{}
	n := len(entries)
	sorted := append([]ranked(nil), entries...)
	sort.SliceStable(sorted, func(a, b int) bool { return sorted[a].value < sorted[b].value })
	for i := 0; i < n; {
		j := i
		for j < n && sorted[j].value == sorted[i].value {
			j++
		}
		rank := (float64(i) + float64(j-i-1)/2) / float64(n)
		for k := i; k < j; k++ {
			ranks[sorted[k].key] = rank
		}
		i = j
	}
	return ranks
}

type Trend struct {
	Direction string `json:"direction"`
	Recent    int    `json:"recent"`
	Total     int    `json:"total"`
}

// trendOf reads the window's last month as the month in progress, so the
// cooling ratio sits low enough that a partial month alone cannot cross it.
func trendOf(monthly []int) Trend {
	cut := max(0, len(monthly)-trendRecentMonths)
	recent, prior := sum(monthly[cut:]), sum(monthly[:cut])
	t := Trend{Direction: "steady", Recent: recent, Total: recent + prior}
	if t.Total >= 4 {
		recentRate := float64(recent) / float64(max(1, len(monthly)-cut))
		priorRate := float64(prior) / float64(max(1, cut))
		switch {
		case prior == 0:
			t.Direction = "new"
		case recentRate >= priorRate*1.5:
			t.Direction = "rising"
		case recentRate <= priorRate*0.5:
			t.Direction = "cooling"
		}
	}
	return t
}

func sum(ns []int) int {
	total := 0
	for _, n := range ns {
		total += n
	}
	return total
}

func toMonthly(byMonth map[int]int, endMonth int) []int {
	monthly := make([]int, windowMonths)
	for month, n := range byMonth {
		if i := windowMonths - 1 - (endMonth - month); i >= 0 && i < windowMonths {
			monthly[i] += n
		}
	}
	return monthly
}
