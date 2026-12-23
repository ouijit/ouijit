package analysis

// omap keeps insertion order, as a JavaScript Map does: every ranking here is
// a stable sort, so ties come out in the order paths were first seen.
type omap[V any] struct {
	at   map[string]int
	list []slot[V]
	dead int
}

type slot[V any] struct {
	key  string
	val  V
	gone bool
}

func newOmap[V any]() *omap[V] { return &omap[V]{at: map[string]int{}} }

func (m *omap[V]) get(k string) (V, bool) {
	if i, ok := m.at[k]; ok {
		return m.list[i].val, true
	}
	var zero V
	return zero, false
}

func (m *omap[V]) has(k string) bool { _, ok := m.at[k]; return ok }

func (m *omap[V]) set(k string, v V) {
	if i, ok := m.at[k]; ok {
		m.list[i].val = v
		return
	}
	if m.dead > 64 && m.dead > len(m.list)/2 {
		m.compact()
	}
	m.at[k] = len(m.list)
	m.list = append(m.list, slot[V]{key: k, val: v})
}

func (m *omap[V]) del(k string) {
	if i, ok := m.at[k]; ok {
		delete(m.at, k)
		var zero V
		m.list[i] = slot[V]{gone: true, val: zero}
		m.dead++
	}
}

func (m *omap[V]) size() int { return len(m.at) }

// each may delete as it goes; it must not add.
func (m *omap[V]) each(f func(k string, v V)) {
	for i := 0; i < len(m.list); i++ {
		if s := m.list[i]; !s.gone {
			f(s.key, s.val)
		}
	}
}

func (m *omap[V]) keys() []string {
	out := make([]string, 0, len(m.at))
	m.each(func(k string, _ V) { out = append(out, k) })
	return out
}

func (m *omap[V]) compact() {
	kept := make([]slot[V], 0, len(m.at))
	for _, s := range m.list {
		if !s.gone {
			m.at[s.key] = len(kept)
			kept = append(kept, s)
		}
	}
	m.list, m.dead = kept, 0
}
