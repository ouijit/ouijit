package orchestration

import (
	"encoding/json"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/chats"
	"github.com/ouijit/ouijit/ouid-go/internal/core"
	"github.com/ouijit/ouijit/ouid-go/internal/follows"
	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
	"github.com/ouijit/ouijit/ouid-go/internal/logx"
	"github.com/ouijit/ouijit/ouid-go/internal/machines"
)

const (
	leaseFor  = 30 * time.Second
	grace     = 10 * time.Second
	coalesce  = 250 * time.Millisecond
	refreshIn = 15 * time.Second
	renewIn   = 10 * time.Second
)

var (
	log       = logx.Scope("orchestration")
	rebuiltOn = regexp.MustCompile(`^(agent-hook-status|pty:exit:|automations:changed|task:status|cli-change|cli:task-|homeChat:changed)`)
)

type remote struct {
	link    machines.Link
	part    *Part
	stop    chan struct{}
	pending bool
}

// running is the Overview while anyone holds a lease on it.
type running struct {
	activity *activity
	mu       sync.Mutex
	local    *Part
	remotes  map[string]*remote
	machines bool
	timer    *time.Timer
	building bool
	again    bool
	ready    chan struct{}
	stops    []func()
	stopped  bool
}

type lease struct {
	expires time.Time
	own     bool
}

var state = struct {
	sync.Mutex
	leases   map[string]*lease
	current  *running
	stopping *time.Timer
	sweeping *time.Ticker
}{leases: map[string]*lease{}}

func start() *running {
	r := &running{activity: newActivity(), local: emptyPart("local", "", "live"), remotes: map[string]*remote{}, ready: make(chan struct{})}
	for _, i := range chats.List() {
		id, _ := i["id"].(string)
		if snap := chats.GetSnapshot(id); snap != nil {
			r.activity.learn(id, snap.Nodes)
		}
	}
	r.stops = append(r.stops, ipc.Tap(func(channel string, _ []any) {
		if rebuiltOn.MatchString(channel) {
			r.soon()
		}
	}))
	refresh := time.NewTicker(refreshIn)
	done := make(chan struct{})
	go func() {
		for {
			select {
			case <-refresh.C:
				r.soon()
			case <-done:
				return
			}
		}
	}()
	r.stops = append(r.stops, func() {
		refresh.Stop()
		close(done)
	})
	go func() {
		r.rebuild()
		close(r.ready)
	}()
	return r
}

func (r *running) message(m Message) { ipc.Push("orchestration:message", m) }

func (r *running) snapshot(own bool) map[string]any {
	r.mu.Lock()
	defer r.mu.Unlock()
	parts := []*Part{r.local}
	if !own {
		for _, rm := range r.remotes {
			parts = append(parts, rm.part)
		}
	}
	return map[string]any{"parts": parts}
}

func (r *running) soon() {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.timer != nil || r.stopped {
		return
	}
	r.timer = time.AfterFunc(coalesce, func() {
		r.mu.Lock()
		r.timer = nil
		r.mu.Unlock()
		r.rebuild()
	})
}

func (r *running) rebuild() {
	r.mu.Lock()
	if r.building {
		r.again = true
		r.mu.Unlock()
		return
	}
	r.building = true
	r.mu.Unlock()
	next := buildLocal(r.activity)
	r.mu.Lock()
	if patch := diffPart(r.local, next); patch != nil && !r.stopped {
		next.Version = patch["version"].(int)
		r.local = next
		ipc.Push("orchestration:patch", patch)
	}
	r.building = false
	again := r.again
	r.again = false
	r.mu.Unlock()
	if again {
		r.soon()
	}
}

func (r *running) hearChat(id string, e chats.Sequenced) {
	if r.activity.hear(id, e, r.message) {
		r.soon()
	}
}

// followMachines: other machines' parts are wanted only by a watcher of the whole picture, not by another machine.
func (r *running) followMachines(wanted bool) {
	r.mu.Lock()
	if wanted == r.machines {
		r.mu.Unlock()
		return
	}
	r.machines = wanted
	var hosts []string
	for host := range r.remotes {
		hosts = append(hosts, host)
	}
	r.mu.Unlock()
	if !wanted {
		for _, host := range hosts {
			r.drop(host)
		}
		return
	}
	for _, l := range machines.Links() {
		go r.link(l)
	}
}

func (r *running) linked(l machines.Link) {
	r.mu.Lock()
	wanted := r.machines
	r.mu.Unlock()
	if wanted {
		go r.link(l)
	}
}

func (r *running) unlinked(host string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	rm := r.remotes[host]
	if rm == nil {
		return
	}
	if rm.stop != nil {
		close(rm.stop)
		rm.stop = nil
	}
	part := *rm.part
	part.State = "unreachable"
	part.Version++
	rm.part = &part
	ipc.Push("orchestration:patch", map[string]any{"host": host, "version": part.Version, "state": part.State})
}

func (r *running) heard(host, channel string, args []json.RawMessage) {
	r.mu.Lock()
	rm := r.remotes[host]
	if rm == nil || rm.pending || rm.part.State != "live" || len(args) == 0 {
		r.mu.Unlock()
		return
	}
	if channel == "orchestration:message" {
		r.mu.Unlock()
		var m Message
		if json.Unmarshal(args[0], &m) == nil {
			m.From = qualify(host, m.From)
			r.message(m)
		}
		return
	}
	if channel != "orchestration:patch" {
		r.mu.Unlock()
		return
	}
	var patch map[string]any
	if json.Unmarshal(args[0], &patch) != nil || patch["host"] != "local" {
		r.mu.Unlock()
		return
	}
	ours := qualifyPatch(host, rm.link.Name, patch)
	part := applyToPart(rm.part, ours)
	if part == nil {
		l := rm.link
		r.mu.Unlock()
		go r.link(l)
		return
	}
	rm.part = part
	r.mu.Unlock()
	ipc.Push("orchestration:patch", ours)
}

func machineLease() string { return "machine:" + core.ID() }

func (r *running) link(l machines.Link) {
	r.mu.Lock()
	had := r.remotes[l.Host]
	if had != nil && had.pending {
		r.mu.Unlock()
		return
	}
	if had != nil && had.stop != nil {
		close(had.stop)
	}
	rm := &remote{link: l, part: emptyPart(l.Host, l.Name, "live"), pending: true}
	if had != nil {
		rm.part = had.part
	}
	r.remotes[l.Host] = rm
	if !l.Overview {
		rm.pending = false
		older := emptyPart(l.Host, l.Name, "older")
		older.Version = rm.part.Version + 1
		rm.part = older
		r.mu.Unlock()
		ipc.Push("orchestration:patch", map[string]any{"host": l.Host, "version": older.Version, "reset": older})
		return
	}
	r.mu.Unlock()
	leaseID := machineLease()
	raw, err := l.Call("orchestration:watch", leaseID, true)
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.remotes[l.Host] != rm {
		return
	}
	rm.pending = false
	if err != nil {
		log.Info("machine not watched", "host", l.Host, "error", err.Error())
		return
	}
	var snap struct {
		Parts []*Part `json:"parts"`
	}
	if json.Unmarshal(raw, &snap) != nil {
		return
	}
	for _, theirs := range snap.Parts {
		if theirs.Host != "local" {
			continue
		}
		part := qualifyPart(l.Host, l.Name, theirs)
		rm.part = part
		ipc.Push("orchestration:patch", map[string]any{"host": l.Host, "version": part.Version, "reset": part})
		stop := make(chan struct{})
		rm.stop = stop
		go func() {
			tick := time.NewTicker(renewIn)
			defer tick.Stop()
			for {
				select {
				case <-stop:
					return
				case <-tick.C:
					held, err := l.Call("orchestration:renew", leaseID)
					if err == nil && string(held) == "false" {
						r.mu.Lock()
						same := r.remotes[l.Host] == rm
						r.mu.Unlock()
						if same {
							go r.link(l)
						}
						return
					}
				}
			}
		}()
		return
	}
}

func (r *running) drop(host string) {
	r.mu.Lock()
	rm := r.remotes[host]
	if rm == nil {
		r.mu.Unlock()
		return
	}
	if rm.stop != nil {
		close(rm.stop)
		rm.stop = nil
	}
	delete(r.remotes, host)
	r.mu.Unlock()
	if rm.link.Overview {
		go func() { _, _ = rm.link.Call("orchestration:unwatch", machineLease()) }()
	}
}

func (r *running) stop() {
	r.mu.Lock()
	r.stopped = true
	if r.timer != nil {
		r.timer.Stop()
	}
	stops := r.stops
	r.mu.Unlock()
	for _, s := range stops {
		s()
	}
	r.followMachines(false)
}

// qualify names another machine's automation for it, so one there cannot be taken for one here with the same id.
func qualify(host, key string) string {
	if id, ok := strings.CutPrefix(key, "automation:"); ok {
		return "automation:" + host + ":" + id
	}
	return key
}

func qualifyItems(host string, items []map[string]any, field string) []map[string]any {
	out := make([]map[string]any, len(items))
	for i, item := range items {
		copied := map[string]any{}
		for k, v := range item {
			copied[k] = v
		}
		if s, ok := copied[field].(string); ok {
			copied[field] = qualify(host, s)
		}
		out[i] = copied
	}
	return out
}

func qualifyFollows(host string, fs []follows.Follow) []follows.Follow {
	out := make([]follows.Follow, len(fs))
	for i, f := range fs {
		out[i] = follows.Follow{Subject: qualify(host, f.Subject), Chat: f.Chat}
	}
	return out
}

func qualifyPart(host, name string, p *Part) *Part {
	q := *p
	q.Host, q.Name = host, name
	q.Chats = qualifyItems(host, orEmpty(p.Chats), "automation")
	q.Tasks = orEmpty(p.Tasks)
	q.PRs = orEmpty(p.PRs)
	q.Automations = qualifyItems(host, orEmpty(p.Automations), "key")
	q.Follows = qualifyFollows(host, p.Follows)
	return &q
}

func orEmpty(items []map[string]any) []map[string]any {
	if items == nil {
		return []map[string]any{}
	}
	return items
}

func qualifyPatch(host, name string, patch map[string]any) map[string]any {
	out := map[string]any{}
	for k, v := range patch {
		out[k] = v
	}
	out["host"] = host
	if reset, ok := patch["reset"]; ok {
		var p Part
		if remarshal(reset, &p) == nil {
			out["reset"] = qualifyPart(host, name, &p)
		}
	}
	if c, ok := patch["chats"].(map[string]any); ok {
		changed := map[string]any{}
		for k, v := range c {
			changed[k] = v
		}
		if set, ok := c["set"]; ok {
			var items []map[string]any
			_ = remarshal(set, &items)
			changed["set"] = qualifyItems(host, items, "automation")
		}
		out["chats"] = changed
	}
	if a, ok := patch["automations"].(map[string]any); ok {
		changed := map[string]any{}
		if set, ok := a["set"]; ok {
			var items []map[string]any
			_ = remarshal(set, &items)
			changed["set"] = qualifyItems(host, items, "key")
		}
		if remove, ok := a["remove"].([]any); ok {
			keys := make([]string, 0, len(remove))
			for _, k := range remove {
				s, _ := k.(string)
				keys = append(keys, qualify(host, s))
			}
			changed["remove"] = keys
		}
		out["automations"] = changed
	}
	if fs, ok := patch["follows"]; ok {
		var list []follows.Follow
		_ = remarshal(fs, &list)
		out["follows"] = qualifyFollows(host, list)
	}
	return out
}

func remarshal(v any, into any) error {
	raw, err := json.Marshal(v)
	if err != nil {
		return err
	}
	return json.Unmarshal(raw, into)
}

func sweep() {
	state.Lock()
	now := time.Now()
	for id, l := range state.leases {
		if !l.expires.After(now) {
			delete(state.leases, id)
		}
	}
	state.Unlock()
	settle()
}

// settle starts, stops, or reaches for other machines, as the leases held now call for.
func settle() *running {
	state.Lock()
	if len(state.leases) == 0 {
		if state.sweeping != nil {
			state.sweeping.Stop()
			state.sweeping = nil
		}
		if state.current != nil && state.stopping == nil {
			state.stopping = time.AfterFunc(grace, func() {
				state.Lock()
				state.stopping = nil
				if len(state.leases) > 0 || state.current == nil {
					state.Unlock()
					return
				}
				r := state.current
				state.current = nil
				state.Unlock()
				r.stop()
			})
		}
		state.Unlock()
		return nil
	}
	if state.stopping != nil {
		state.stopping.Stop()
		state.stopping = nil
	}
	if state.sweeping == nil {
		t := time.NewTicker(renewIn / 2)
		state.sweeping = t
		go func() {
			for range t.C {
				sweep()
			}
		}()
	}
	if state.current == nil {
		state.current = start()
	}
	r := state.current
	whole := false
	for _, l := range state.leases {
		whole = whole || !l.own
	}
	state.Unlock()
	r.followMachines(whole)
	return r
}

func current() *running {
	state.Lock()
	defer state.Unlock()
	return state.current
}

func watch(id string, own bool) map[string]any {
	state.Lock()
	state.leases[id] = &lease{expires: time.Now().Add(leaseFor), own: own}
	state.Unlock()
	r := settle()
	<-r.ready
	return r.snapshot(own)
}

func renew(id string) bool {
	state.Lock()
	defer state.Unlock()
	l := state.leases[id]
	if l == nil {
		return false
	}
	l.expires = time.Now().Add(leaseFor)
	return true
}

func unwatch(id string) {
	state.Lock()
	_, held := state.leases[id]
	delete(state.leases, id)
	state.Unlock()
	if held {
		settle()
	}
}

// sentElsewhere: a message sent from here to a chat on another machine,
// which is never told who sent it, so the packet is drawn from this side.
func sentElsewhere(from, to string) {
	if r := current(); r != nil {
		r.message(Message{ID: uuid(), From: from, To: to, At: time.Now().UnixMilli()})
	}
}

func init() {
	ipc.Handle("orchestration:watch", func(a ipc.Args) (any, error) { return watch(a.String(0), a.Bool(1)), nil })
	ipc.Handle("orchestration:renew", func(a ipc.Args) (any, error) { return renew(a.String(0)), nil })
	ipc.Handle("orchestration:unwatch", func(a ipc.Args) (any, error) {
		unwatch(a.String(0))
		return nil, nil
	})
	ipc.Handle("orchestration:task-git", func(a ipc.Args) (any, error) { return taskGit(a.String(0), int(a.Int(1))), nil })
	chats.Subscribe(func(id string, e chats.Sequenced) {
		if r := current(); r != nil {
			r.hearChat(id, e)
		}
	})
	follows.OnChange(func() {
		if r := current(); r != nil {
			r.soon()
		}
	})
	follows.SentElsewhere = sentElsewhere
	machines.OnNews(func(n machines.News) {
		r := current()
		if r == nil {
			return
		}
		switch n.Kind {
		case "linked":
			for _, l := range machines.Links() {
				if l.Host == n.Host {
					r.linked(l)
				}
			}
		case "unlinked":
			r.unlinked(n.Host)
		case "orchestration":
			r.heard(n.Host, n.Channel, n.Args)
		}
	})
}
