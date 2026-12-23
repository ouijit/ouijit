// Package analysis is hotspots and change coupling read from a project's git
// history, behind its experimental flag.
package analysis

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
	"github.com/ouijit/ouijit/ouid-go/internal/logx"
	"github.com/ouijit/ouijit/ouid-go/internal/store"
)

var log = logx.Scope("analysis")

type FileSignal struct {
	Score
	Commits     int          `json:"commits"`
	Added       int          `json:"added"`
	Deleted     int          `json:"deleted"`
	Monthly     []int        `json:"monthly"`
	Trend       Trend        `json:"trend"`
	TopAuthors  []AuthorPart `json:"topAuthors"`
	AuthorCount int          `json:"authorCount"`
	Complexity  *Complexity  `json:"complexity"`
}

type AuthorPart struct {
	Name  string  `json:"name"`
	Share float64 `json:"share"`
}

type Partner struct {
	Path   string  `json:"path"`
	Degree float64 `json:"degree"`
}

type FileAnalysis struct {
	Signal  FileSignal `json:"signal"`
	Missing []Partner  `json:"missing"`
}

type PairSignal struct {
	A      string  `json:"a"`
	B      string  `json:"b"`
	Shared int     `json:"shared"`
	Degree float64 `json:"degree"`
}

type HotspotRow struct {
	Path    string     `json:"path"`
	Signal  FileSignal `json:"signal"`
	Partner *Partner   `json:"partner"`
}

type ModuleNode struct {
	Path     string        `json:"path"`
	Commits  int           `json:"commits"`
	Share    float64       `json:"share"`
	Files    int           `json:"files"`
	Hotspots int           `json:"hotspots"`
	Monthly  []int         `json:"monthly"`
	Trend    Trend         `json:"trend"`
	Children []*ModuleNode `json:"children"`
}

type Owner struct {
	Name   string  `json:"name"`
	MainOf int     `json:"mainOf"`
	Share  float64 `json:"share"`
}

type Overview struct {
	CommitCount     int           `json:"commitCount"`
	FileCount       int           `json:"fileCount"`
	EndMonth        int           `json:"endMonth"`
	Monthly         []int         `json:"monthly"`
	Trend           Trend         `json:"trend"`
	Hotspots        []HotspotRow  `json:"hotspots"`
	Modules         []*ModuleNode `json:"modules"`
	ModuleCouplings []PairSignal  `json:"moduleCouplings"`
	Couplings       []PairSignal  `json:"couplings"`
	Owners          []Owner       `json:"owners"`
}

type projectAnalysis struct {
	lastSha      string
	builtInMonth int
	model        *model
	complexity   *omap[Complexity]
	scores       *omap[Score]
	overview     *Overview
}

type scanRun struct {
	done   chan struct{}
	result *projectAnalysis
}

// Nothing is persisted: all of it derives from git history. Only a few
// projects are held, since a model runs to tens of megabytes on a large repo.
var (
	mu          sync.Mutex
	cache       = newOmap[*projectAnalysis]()
	inflight    = map[string]*scanRun{}
	attemptedAt = map[string]time.Time{}
)

const (
	maxCachedProjects  = 4
	refreshMinInterval = 25 * time.Second
	complexityFiles    = 200
	complexityMaxBytes = 2 * 1024 * 1024
)

func enabled(project string) bool {
	raw, _ := store.GlobalSetting("experimental:" + project)
	var flags map[string]any
	_ = json.Unmarshal([]byte(raw), &flags)
	on := truthy(flags["analysis"])
	if !on {
		Invalidate(project)
	}
	return on
}

func truthy(v any) bool {
	switch t := v.(type) {
	case nil:
		return false
	case bool:
		return t
	case float64:
		return t != 0
	case string:
		return t != ""
	}
	return true
}

// Refresh rescans when history moved, at most every 25 s unless forced, so a
// poll can call it blindly.
func Refresh(project string, force bool) {
	if !enabled(project) {
		return
	}
	mu.Lock()
	if pending := inflight[project]; pending != nil {
		mu.Unlock()
		if force {
			<-pending.done
		}
		return
	}
	last, seen := attemptedAt[project]
	if !force && seen && time.Since(last) < refreshMinInterval {
		mu.Unlock()
		return
	}
	attemptedAt[project] = time.Now()
	mu.Unlock()
	scanProject(project)
}

func read(project string) *projectAnalysis {
	if !enabled(project) {
		return nil
	}
	mu.Lock()
	cached, ok := cache.get(project)
	mu.Unlock()
	if ok {
		return cached
	}
	return scanProject(project)
}

// Signals are by path, in the order they were asked for.
type Signals struct {
	paths  []string
	ByPath map[string]FileAnalysis
}

func (s Signals) MarshalJSON() ([]byte, error) {
	var b bytes.Buffer
	b.WriteByte('{')
	for i, p := range s.paths {
		if i > 0 {
			b.WriteByte(',')
		}
		key, _ := json.Marshal(p)
		value, err := json.Marshal(s.ByPath[p])
		if err != nil {
			return nil, err
		}
		b.Write(key)
		b.WriteByte(':')
		b.Write(value)
	}
	b.WriteByte('}')
	return b.Bytes(), nil
}

// DiffSignals is nil while the project's flag is off.
func DiffSignals(project string, paths []string) *Signals {
	a := read(project)
	if a == nil {
		return nil
	}
	mu.Lock()
	defer mu.Unlock()
	month := thisMonth()
	asked := map[string]bool{}
	for _, p := range paths {
		asked[p] = true
	}
	signals := &Signals{ByPath: map[string]FileAnalysis{}}
	for _, p := range paths {
		if _, seen := signals.ByPath[p]; seen {
			continue
		}
		if signal := toFileSignal(a, p, month); signal != nil {
			signals.paths = append(signals.paths, p)
			signals.ByPath[p] = FileAnalysis{Signal: *signal, Missing: missingPartners(a.model, p, asked)}
		}
	}
	return signals
}

func missingPartners(m *model, p string, asked map[string]bool) []Partner {
	out := []Partner{}
	keys, ok := m.pairsByPath.get(p)
	if !ok {
		return out
	}
	keys.each(func(key string, _ struct{}) {
		shared, _ := m.couplings.get(key)
		if shared < couplingMinShared {
			return
		}
		a, b := splitPairKey(key)
		partner := a
		if a == p {
			partner = b
		}
		if asked[partner] {
			return
		}
		if degree := pairDegree(m.files, a, b, shared); degree >= couplingMinDegree {
			out = append(out, Partner{Path: partner, Degree: degree})
		}
	})
	sort.SliceStable(out, func(i, j int) bool { return out[i].Degree > out[j].Degree })
	return out[:min(len(out), 3)]
}

func OverviewOf(project string) *Overview {
	a := read(project)
	if a == nil {
		return nil
	}
	mu.Lock()
	defer mu.Unlock()
	if a.overview != nil {
		return a.overview
	}
	month := thisMonth()
	m := a.model

	couplings := rankPairs(m.couplings, func(p string) (int, bool) {
		s, ok := m.files.get(p)
		if !ok {
			return 0, false
		}
		return s.commits, true
	})
	strongest := strongestPartners(couplings)

	type scored struct {
		path  string
		score float64
	}
	var hot []scored
	a.scores.each(func(p string, s Score) {
		if s.Score > 0 {
			hot = append(hot, scored{p, s.Score})
		}
	})
	sort.SliceStable(hot, func(i, j int) bool { return hot[i].score > hot[j].score })
	hotspots := []HotspotRow{}
	for _, h := range hot[:min(len(hot), 30)] {
		if signal := toFileSignal(a, h.path, month); signal != nil {
			row := HotspotRow{Path: h.path, Signal: *signal}
			if partner, ok := strongest[h.path]; ok {
				row.Partner = &partner
			}
			hotspots = append(hotspots, row)
		}
	}

	type mainAuthor struct {
		name   string
		mainOf int
	}
	byEmail := newOmap[*mainAuthor]()
	m.authors.each(func(_ string, authors *omap[*authorStats]) {
		topEmail, topName, top := "", "", 0
		found := false
		authors.each(func(email string, author *authorStats) {
			if author.commits > top {
				top, topEmail, topName, found = author.commits, email, author.name, true
			}
		})
		if !found {
			return
		}
		if entry, ok := byEmail.get(topEmail); ok {
			entry.mainOf++
		} else {
			byEmail.set(topEmail, &mainAuthor{name: topName, mainOf: 1})
		}
	})
	fileCount := m.files.size()
	var mains []*mainAuthor
	byEmail.each(func(_ string, v *mainAuthor) { mains = append(mains, v) })
	sort.SliceStable(mains, func(i, j int) bool { return mains[i].mainOf > mains[j].mainOf })
	owners := []Owner{}
	for _, o := range mains[:min(len(mains), 8)] {
		share := 0.0
		if fileCount > 0 {
			share = float64(o.mainOf) / float64(fileCount)
		}
		owners = append(owners, Owner{Name: o.name, MainOf: o.mainOf, Share: share})
	}

	monthly := toMonthly(m.commitsByMonth, month)
	moduleCouplings := rankPairs(m.dirCouplings, func(p string) (int, bool) {
		s, ok := m.dirs.get(p)
		if !ok {
			return 0, false
		}
		return s.commits, true
	})
	a.overview = &Overview{
		CommitCount:     m.commitCount,
		FileCount:       fileCount,
		EndMonth:        month,
		Monthly:         monthly,
		Trend:           trendOf(monthly),
		Hotspots:        hotspots,
		Modules:         buildModules(a, month),
		ModuleCouplings: moduleCouplings[:min(len(moduleCouplings), 30)],
		Couplings:       couplings[:min(len(couplings), 30)],
		Owners:          owners,
	}
	return a.overview
}

func pairDegree(files *omap[*fileStats], a, b string, shared int) float64 {
	return degreeOf(func(p string) (int, bool) {
		s, ok := files.get(p)
		if !ok {
			return 0, false
		}
		return s.commits, true
	}, a, b, shared)
}

func degreeOf(commits func(string) (int, bool), a, b string, shared int) float64 {
	of := func(p string) int {
		if n, ok := commits(p); ok {
			return n
		}
		return shared
	}
	return float64(shared) / float64(max(of(a), of(b)))
}

// rankPairs shrinks degree by how much evidence there is, for the sort only:
// three commits that happened to coincide would otherwise outrank seventy.
func rankPairs(pairs *omap[int], commits func(string) (int, bool)) []PairSignal {
	type weighted struct {
		pair   PairSignal
		weight float64
	}
	var all []weighted
	pairs.each(func(key string, shared int) {
		if shared < couplingMinShared {
			return
		}
		a, b := splitPairKey(key)
		degree := degreeOf(commits, a, b, shared)
		all = append(all, weighted{PairSignal{a, b, shared, degree}, degree * float64(shared) / float64(shared+5)})
	})
	sort.SliceStable(all, func(i, j int) bool { return all[i].weight > all[j].weight })
	out := []PairSignal{}
	for _, w := range all {
		out = append(out, w.pair)
	}
	return out
}

func strongestPartners(ranked []PairSignal) map[string]Partner {
	best := map[string]Partner{}
	for _, pair := range ranked {
		if pair.Degree < couplingMinDegree {
			continue
		}
		if _, ok := best[pair.A]; !ok {
			best[pair.A] = Partner{pair.B, pair.Degree}
		}
		if _, ok := best[pair.B]; !ok {
			best[pair.B] = Partner{pair.A, pair.Degree}
		}
	}
	return best
}

// buildModules caps depth and breadth: past those a monorepo turns this into
// a file browser.
func buildModules(a *projectAnalysis, month int) []*ModuleNode {
	filesUnder, hotUnder := map[string]int{}, map[string]int{}
	a.scores.each(func(p string, s Score) {
		for _, dir := range ancestorDirs(p) {
			filesUnder[dir]++
			if s.Tier == "hot" {
				hotUnder[dir]++
			}
		}
	})
	total := a.model.commitCount
	nodes := newOmap[*ModuleNode]()
	a.model.dirs.each(func(dir string, stats *activity) {
		if depthOf(dir) > 4 {
			return
		}
		monthly := toMonthly(stats.byMonth, month)
		share := 0.0
		if total > 0 {
			share = float64(stats.commits) / float64(total)
		}
		nodes.set(dir, &ModuleNode{Path: dir, Commits: stats.commits, Share: share, Files: filesUnder[dir],
			Hotspots: hotUnder[dir], Monthly: monthly, Trend: trendOf(monthly), Children: []*ModuleNode{}})
	})
	roots := []*ModuleNode{}
	nodes.each(func(_ string, node *ModuleNode) {
		if parent, ok := nodes.get(dirOf(node.Path)); ok {
			parent.Children = append(parent.Children, node)
			node.Share = 0
			if parent.Commits > 0 {
				node.Share = float64(node.Commits) / float64(parent.Commits)
			}
		} else {
			roots = append(roots, node)
		}
	})
	var rank func(list []*ModuleNode) []*ModuleNode
	rank = func(list []*ModuleNode) []*ModuleNode {
		sort.SliceStable(list, func(i, j int) bool {
			if list[i].Hotspots != list[j].Hotspots {
				return list[i].Hotspots > list[j].Hotspots
			}
			return list[i].Commits > list[j].Commits
		})
		list = list[:min(len(list), 12)]
		for _, node := range list {
			node.Children = rank(node.Children)
		}
		return list
	}
	return rank(roots)
}

func toFileSignal(a *projectAnalysis, p string, month int) *FileSignal {
	stats, ok := a.model.files.get(p)
	score, scored := a.scores.get(p)
	if !ok || !scored {
		return nil
	}
	topAuthors := []AuthorPart{}
	authorCount := 0
	if byEmail, ok := a.model.authors.get(p); ok {
		var all []*authorStats
		byEmail.each(func(_ string, s *authorStats) { all = append(all, s) })
		sort.SliceStable(all, func(i, j int) bool { return all[i].commits > all[j].commits })
		for _, s := range all[:min(len(all), 3)] {
			share := 0.0
			if stats.commits > 0 {
				share = float64(s.commits) / float64(stats.commits)
			}
			topAuthors = append(topAuthors, AuthorPart{s.name, share})
		}
		authorCount = byEmail.size()
	}
	monthly := toMonthly(stats.byMonth, month)
	signal := &FileSignal{Score: score, Commits: stats.commits, Added: stats.added, Deleted: stats.deleted,
		Monthly: monthly, Trend: trendOf(monthly), TopAuthors: topAuthors, AuthorCount: authorCount}
	if c, ok := a.complexity.get(p); ok {
		signal.Complexity = &c
	}
	return signal
}

func scanProject(project string) *projectAnalysis {
	mu.Lock()
	if pending := inflight[project]; pending != nil {
		mu.Unlock()
		<-pending.done
		return pending.result
	}
	run := &scanRun{done: make(chan struct{})}
	inflight[project] = run
	mu.Unlock()

	result, err := scan(project)
	mu.Lock()
	if err != nil {
		log.Warn("scan failed", "projectPath", project, "error", err.Error())
		result, _ = cache.get(project)
	}
	delete(inflight, project)
	mu.Unlock()
	run.result = result
	close(run.done)
	return result
}

// Invalidate drops a project's model: it was removed, or its flag went off.
func Invalidate(project string) {
	mu.Lock()
	defer mu.Unlock()
	cache.del(project)
	delete(attemptedAt, project)
}

func scan(project string) (*projectAnalysis, error) {
	ref := mainBranch(project)
	out, err := git(project, "rev-parse", "--verify", ref+"^{commit}")
	sha := strings.TrimSpace(out)
	if err != nil || sha == "" {
		return nil, nil
	}
	month := thisMonth()
	mu.Lock()
	cached, _ := cache.get(project)
	mu.Unlock()
	// A model carried across a month boundary would drift from the window it
	// was built for, so a new month starts over.
	var prev *projectAnalysis
	if cached != nil && cached.builtInMonth == month {
		prev = cached
	}
	if prev != nil && prev.lastSha == sha {
		return prev, nil
	}

	var a *projectAnalysis
	var touched map[string]bool
	if prev != nil && isAncestor(project, prev.lastSha, sha) {
		commits, err := readLog(project, prev.lastSha+".."+sha)
		if err != nil {
			return nil, err
		}
		touched = map[string]bool{}
		for _, c := range commits {
			for _, f := range c.files {
				touched[f.path] = true
			}
		}
		mu.Lock()
		foldCommits(prev.model, commits)
		mu.Unlock()
		a = prev
	} else {
		commits, err := readLog(project, sha)
		if err != nil {
			return nil, err
		}
		m := emptyModel()
		foldCommits(m, commits)
		a = &projectAnalysis{builtInMonth: month, model: m, complexity: newOmap[Complexity](), scores: newOmap[Score]()}
	}

	complexity := readComplexity(project, a.model, a.complexity, touched)
	scores := scoreFiles(a.model, complexity)
	mu.Lock()
	defer mu.Unlock()
	a.lastSha, a.complexity, a.scores, a.overview = sha, complexity, scores, nil
	cache.del(project)
	cache.set(project, a)
	for cache.size() > maxCachedProjects {
		oldest := cache.keys()[0]
		cache.del(oldest)
		delete(attemptedAt, oldest)
	}
	return a, nil
}

func isAncestor(project, ancestor, descendant string) bool {
	_, err := git(project, "merge-base", "--is-ancestor", ancestor, descendant)
	return err == nil
}

// machineWritten files change constantly and nest deeply, so they would top
// every hotspot list; they stay in coupling, where "usually changes with
// package-lock.json" is a real reminder.
var machineWritten = map[string]bool{"package-lock.json": true, "yarn.lock": true, "pnpm-lock.yaml": true,
	"bun.lockb": true, "Cargo.lock": true, "Gemfile.lock": true, "poetry.lock": true, "uv.lock": true,
	"composer.lock": true, "go.sum": true}

// readComplexity reads the most-changed files from the working tree; with
// `touched` set, a file the fold did not move keeps what was read for it last.
func readComplexity(project string, m *model, known *omap[Complexity], touched map[string]bool) *omap[Complexity] {
	type candidate struct {
		path    string
		commits int
	}
	var candidates []candidate
	m.files.each(func(p string, s *fileStats) {
		if !machineWritten[basename(p)] {
			candidates = append(candidates, candidate{p, s.commits})
		}
	})
	sort.SliceStable(candidates, func(i, j int) bool { return candidates[i].commits > candidates[j].commits })

	out := newOmap[Complexity]()
	for _, c := range candidates[:min(len(candidates), complexityFiles)] {
		if touched != nil && !touched[c.path] {
			if cached, ok := known.get(c.path); ok {
				out.set(c.path, cached)
				continue
			}
		}
		full := filepath.Join(project, c.path)
		info, err := os.Stat(full)
		if err != nil || info.Size() > complexityMaxBytes {
			continue
		}
		body, err := os.ReadFile(full)
		if err != nil {
			continue
		}
		out.set(c.path, complexityOf(string(body)))
	}
	return out
}

var hardened = []string{"-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null",
	"-c", "protocol.ext.allow=never", "-c", "core.sshCommand=ssh"}

func git(dir string, args ...string) (string, error) {
	cmd := exec.Command("git", append(append([]string{}, hardened...), args...)...)
	cmd.Dir = dir
	out, err := cmd.Output()
	if err != nil {
		return string(out), fmt.Errorf("git %s: %w", strings.Join(args, " "), err)
	}
	return string(out), nil
}

func mainBranch(project string) string {
	out, err := git(project, "branch", "--list", "main", "master")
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

func init() {
	ipc.Handle("analysis:refresh", func(a ipc.Args) (any, error) {
		Refresh(a.String(0), a.Bool(1))
		return nil, nil
	})
	ipc.Handle("analysis:diff-signals", func(a ipc.Args) (any, error) {
		var paths []string
		_ = a.Bind(1, &paths)
		if s := DiffSignals(a.String(0), paths); s != nil {
			return s, nil
		}
		return nil, nil
	})
	ipc.Handle("analysis:overview", func(a ipc.Args) (any, error) {
		if o := OverviewOf(a.String(0)); o != nil {
			return o, nil
		}
		return nil, nil
	})
}
