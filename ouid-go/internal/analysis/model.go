package analysis

import (
	"strings"
	"time"
)

const (
	windowMonths       = 12
	trendRecentMonths  = 3
	couplingMinShared  = 3
	couplingMinDegree  = 0.5
	couplingCommitCap  = 50
	couplingCompactCap = 500_000
)

func monthIndex(at int64) int {
	t := time.Unix(at, 0).UTC()
	return t.Year()*12 + int(t.Month()) - 1
}

func thisMonth() int { return monthIndex(time.Now().Unix()) }

type activity struct {
	commits int
	byMonth map[int]int
}

type fileStats struct {
	activity
	added, deleted int
}

type authorStats struct {
	name    string
	commits int
}

type model struct {
	files *omap[*fileStats]
	dirs  *omap[*activity]
	// path → author email → stats; the email is the identity, the name is shown.
	authors      *omap[*omap[*authorStats]]
	couplings    *omap[int]
	dirCouplings *omap[int]
	// Kept in step with couplings, so a rename touches one file's pairs
	// rather than every pair in the repository.
	pairsByPath    *omap[*omap[struct{}]]
	commitsByMonth map[int]int
	commitCount    int
}

func emptyModel() *model {
	return &model{
		files:          newOmap[*fileStats](),
		dirs:           newOmap[*activity](),
		authors:        newOmap[*omap[*authorStats]](),
		couplings:      newOmap[int](),
		dirCouplings:   newOmap[int](),
		pairsByPath:    newOmap[*omap[struct{}]](),
		commitsByMonth: map[int]int{},
	}
}

func pairKey(a, b string) string {
	if a < b {
		return a + "\x00" + b
	}
	return b + "\x00" + a
}

func splitPairKey(key string) (string, string) {
	a, b, _ := strings.Cut(key, "\x00")
	return a, b
}

func dirOf(p string) string {
	if cut := strings.LastIndex(p, "/"); cut >= 0 {
		return p[:cut]
	}
	return ""
}

func ancestorDirs(p string) []string {
	var dirs []string
	for i := 0; i < len(p); i++ {
		if p[i] == '/' {
			dirs = append(dirs, p[:i])
		}
	}
	return dirs
}

func depthOf(dir string) int { return strings.Count(dir, "/") + 1 }

func basename(p string) string { return p[strings.LastIndex(p, "/")+1:] }

func add(m *omap[int], k string, n int) {
	v, _ := m.get(k)
	m.set(k, v+n)
}

// foldCommits takes commits oldest first: a rename carries forward what its
// old path has gathered so far.
func foldCommits(m *model, commits []logCommit) {
	for _, commit := range commits {
		m.commitCount++
		var paths []string
		dirs := newOmap[struct{}]()
		month := monthIndex(commit.at)
		m.commitsByMonth[month]++

		for _, change := range commit.files {
			if change.oldPath != "" && change.oldPath != change.path {
				migrate(m, change.oldPath, change.path)
			}
			bumpFile(m, change.path, month, change.added, change.deleted)

			byEmail, ok := m.authors.get(change.path)
			if !ok {
				byEmail = newOmap[*authorStats]()
				m.authors.set(change.path, byEmail)
			}
			if author, ok := byEmail.get(commit.email); ok {
				author.commits++
				author.name = commit.name
			} else {
				byEmail.set(commit.email, &authorStats{name: commit.name, commits: 1})
			}
			for _, dir := range ancestorDirs(change.path) {
				dirs.set(dir, struct{}{})
			}
			paths = append(paths, change.path)
		}
		dirs.each(func(dir string, _ struct{}) { bump(m.dirs, dir, month) })

		if len(paths) >= 2 && len(paths) <= couplingCommitCap {
			for i := range paths {
				for j := i + 1; j < len(paths); j++ {
					key := pairKey(paths[i], paths[j])
					if !m.couplings.has(key) {
						index(m, paths[i], key)
						index(m, paths[j], key)
					}
					add(m.couplings, key, 1)
				}
			}
			if m.couplings.size() > couplingCompactCap {
				compact(m)
			}
			parents := newOmap[struct{}]()
			for _, p := range paths {
				if d := dirOf(p); d != "" {
					parents.set(d, struct{}{})
				}
			}
			ds := parents.keys()
			for i := range ds {
				for j := i + 1; j < len(ds); j++ {
					add(m.dirCouplings, pairKey(ds[i], ds[j]), 1)
				}
			}
		}
	}
}

func index(m *model, p, key string) {
	keys, ok := m.pairsByPath.get(p)
	if !ok {
		keys = newOmap[struct{}]()
		m.pairsByPath.set(p, keys)
	}
	keys.set(key, struct{}{})
}

func unindex(m *model, p, key string) {
	keys, ok := m.pairsByPath.get(p)
	if !ok {
		return
	}
	keys.del(key)
	if keys.size() == 0 {
		m.pairsByPath.del(p)
	}
}

func bump(into *omap[*activity], key string, month int) {
	if stats, ok := into.get(key); ok {
		stats.commits++
		stats.byMonth[month]++
		return
	}
	into.set(key, &activity{commits: 1, byMonth: map[int]int{month: 1}})
}

func bumpFile(m *model, key string, month, added, deleted int) {
	if stats, ok := m.files.get(key); ok {
		stats.commits++
		stats.added += added
		stats.deleted += deleted
		stats.byMonth[month]++
		return
	}
	m.files.set(key, &fileStats{activity: activity{commits: 1, byMonth: map[int]int{month: 1}}, added: added, deleted: deleted})
}

// migrate leaves directory stats alone: they record where the file lived when
// each commit landed.
func migrate(m *model, oldPath, newPath string) {
	prev, ok := m.files.get(oldPath)
	if !ok {
		return
	}
	m.files.del(oldPath)
	if current, ok := m.files.get(newPath); ok {
		current.commits += prev.commits
		current.added += prev.added
		current.deleted += prev.deleted
		for month, n := range prev.byMonth {
			current.byMonth[month] += n
		}
	} else {
		m.files.set(newPath, prev)
	}

	if prevAuthors, ok := m.authors.get(oldPath); ok {
		m.authors.del(oldPath)
		if currentAuthors, ok := m.authors.get(newPath); ok {
			prevAuthors.each(func(email string, stats *authorStats) {
				if existing, ok := currentAuthors.get(email); ok {
					existing.commits += stats.commits
				} else {
					currentAuthors.set(email, stats)
				}
			})
		} else {
			m.authors.set(newPath, prevAuthors)
		}
	}

	keys, ok := m.pairsByPath.get(oldPath)
	if !ok {
		return
	}
	m.pairsByPath.del(oldPath)
	keys.each(func(key string, _ struct{}) {
		shared, ok := m.couplings.get(key)
		if !ok {
			return
		}
		m.couplings.del(key)
		a, b := splitPairKey(key)
		other := a
		if a == oldPath {
			other = b
		}
		unindex(m, other, key)
		if other == newPath {
			return
		}
		moved := pairKey(newPath, other)
		if !m.couplings.has(moved) {
			index(m, newPath, moved)
			index(m, other, moved)
		}
		add(m.couplings, moved, shared)
	})
}

func compact(m *model) {
	m.couplings.each(func(key string, shared int) {
		if shared >= couplingMinShared {
			return
		}
		m.couplings.del(key)
		a, b := splitPairKey(key)
		unindex(m, a, key)
		unindex(m, b, key)
	})
}
