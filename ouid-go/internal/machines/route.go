package machines

import (
	"encoding/json"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"sync"

	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
)

// merged are calls whose answer is a list across every machine.
var merged = map[string]bool{
	"get-projects": true, "refresh-projects": true, "pty:get-active-sessions": true, "chat:list-live": true,
	"chat:list-cards": true, "card:states": true, "decisions:list": true, "automations:list": true, "clone:list": true,
}

// projectLists: a machine not connected still shows its projects, as last listed, without being dialed for them.
var projectLists = map[string]bool{"get-projects": true, "refresh-projects": true}

// machineOwn are pushes about the machine itself, which a window shows only for the machine it runs on.
var machineOwn = map[string]bool{"machines:changed": true, "homeChat:changed": true, "capture:shoot": true, "power:changed": true}

// keptHere: a key stays on the machine it was given to, and Chat and what it follows are this machine's.
func keptHere(channel string) bool {
	return channel == "linear:set-credential" || channel == "chat:unfollow" || strings.HasPrefix(channel, "homeChat:")
}

// MachineProjectIcon: a project's image would be kept on its machine, where this app's icon scheme cannot read it.
var MachineProjectIcon = map[string]any{
	"success": false, "problem": "machine", "error": "A project on a machine shows its initials on its color",
}

func machineOfID(id string) *machine {
	mu.Lock()
	defer mu.Unlock()
	for _, m := range machines {
		if m.ids[id] {
			return m
		}
	}
	return nil
}

// named is the machine whose path any of values names, or whose session one of the strings among them is.
func named(values []any) *machine {
	for _, m := range all() {
		prefix := scheme + m.host + "/"
		if anyString(values, func(s string) bool { return strings.HasPrefix(s, prefix) }) {
			return m
		}
	}
	for _, v := range values {
		if s, ok := v.(string); ok {
			if m := machineOfID(s); m != nil {
				return m
			}
		}
	}
	return nil
}

func decodeArgs(args []json.RawMessage) []any {
	out := make([]any, len(args))
	for i, a := range args {
		out[i], _ = decode(a)
	}
	return out
}

// owner is the machine a call is about. A first argument that is a path or an
// id decides, a path here keeping the call here; the strings after an id are
// what is said to it, typed into a terminal or written as a value.
func owner(args []json.RawMessage) *machine {
	values := decodeArgs(args)
	if len(values) == 0 {
		return nil
	}
	first, ok := values[0].(string)
	if !ok {
		return named(values)
	}
	if strings.HasPrefix(first, "/") {
		return nil
	}
	if m := machineOfID(first); m != nil {
		return m
	}
	if m := named([]any{first}); m != nil {
		return m
	}
	var rest []any
	for _, v := range values[1:] {
		if _, isString := v.(string); !isString {
			rest = append(rest, v)
		}
	}
	return named(rest)
}

var requestID = regexp.MustCompile(`^request:(.+):(\d+)$`)

// withLocalRequestID: a remote CLI's request for the window carries that
// ouid's own counter, which this one's could repeat, so it travels here as
// `request:<host>:<n>` and the window's answer goes back under the number.
func withLocalRequestID(host string, args []json.RawMessage) []json.RawMessage {
	if len(args) == 0 {
		return args
	}
	var op map[string]json.RawMessage
	if json.Unmarshal(args[0], &op) != nil {
		return args
	}
	n, err := strconv.ParseFloat(string(op["requestId"]), 64)
	if err != nil {
		return args
	}
	op["requestId"], _ = json.Marshal(fmt.Sprintf("request:%s:%d", host, int64(n)))
	b, _ := json.Marshal(op)
	return append([]json.RawMessage{b}, args[1:]...)
}

func remoteRequest(args []json.RawMessage) (*machine, []json.RawMessage) {
	if len(args) == 0 {
		return nil, nil
	}
	var first string
	if json.Unmarshal(args[0], &first) != nil {
		return nil, nil
	}
	match := requestID.FindStringSubmatch(first)
	if match == nil {
		return nil, nil
	}
	mu.Lock()
	m := machines[match[1]]
	mu.Unlock()
	if m == nil {
		return nil, nil
	}
	return m, append([]json.RawMessage{json.RawMessage(match[2])}, args[1:]...)
}

func (m *machine) remoteCall(channel string, args []json.RawMessage) (json.RawMessage, error) {
	m.dial(false)
	c := m.connection()
	if c == nil {
		mu.Lock()
		detail := m.detail
		mu.Unlock()
		if detail != "" {
			return nil, fmt.Errorf("%s is not connected: %s", m.host, detail)
		}
		return nil, fmt.Errorf("%s is not connected", m.host)
	}
	result, err := c.invoke(channel, toRemoteArgs(m.host, args))
	if err != nil {
		return nil, err
	}
	learnIDs(m, result)
	// A terminal's saved output goes to it as it was printed.
	if channel == "pty:reconnect" {
		return result, nil
	}
	mu.Lock()
	roots := m.roots
	mu.Unlock()
	return toLocal(m.host, roots, result), nil
}

func keyedTo(key string) *machine {
	for _, m := range all() {
		if strings.Contains(key, ":"+scheme+m.host+"/") {
			return m
		}
	}
	return nil
}

func mergeLists(local, remote json.RawMessage) json.RawMessage {
	lv, lok := decode(local)
	rv, rok := decode(remote)
	if !lok || !rok {
		return local
	}
	switch l := lv.(type) {
	case []any:
		if r, ok := rv.([]any); ok {
			return encode(append(l, r...))
		}
	case map[string]any:
		if r, ok := rv.(map[string]any); ok {
			for k, v := range r {
				l[k] = v
			}
			return encode(l)
		}
	}
	return local
}

// reorderEach splits the sidebar's order so each machine keeps its own projects' order.
func reorderEach(paths []string) (any, error) {
	var here []string
	for _, p := range paths {
		if !strings.HasPrefix(p, scheme) {
			here = append(here, p)
		}
	}
	if here == nil {
		here = []string{}
	}
	hereArg, _ := json.Marshal(here)
	ok := true
	answer, err := ipc.Invoke("reorder-projects", ipc.Args{hereArg})
	if err != nil {
		return nil, err
	}
	ok = succeeded(answer)
	for _, m := range all() {
		var theirs []string
		for _, p := range paths {
			if strings.HasPrefix(p, scheme+m.host+"/") {
				theirs = append(theirs, p)
			}
		}
		if len(theirs) == 0 || m.connection() == nil {
			continue
		}
		arg, _ := json.Marshal(theirs)
		raw, err := m.remoteCall("reorder-projects", []json.RawMessage{arg})
		var got struct {
			Success bool `json:"success"`
		}
		if err != nil || json.Unmarshal(raw, &got) != nil || !got.Success {
			ok = false
		}
	}
	return map[string]bool{"success": ok}, nil
}

func succeeded(v any) bool {
	b, _ := json.Marshal(v)
	var got struct {
		Success bool `json:"success"`
	}
	return json.Unmarshal(b, &got) == nil && got.Success
}

func rawArgs(args ipc.Args) []json.RawMessage { return []json.RawMessage(args) }

// routeCall sends a call to the machine it is about, and gathers a listing from every machine.
func routeCall(channel string, args ipc.Args) (any, error, bool) {
	if keptHere(channel) {
		return nil, nil, false
	}
	if channel == "project:set-icon" && owner(rawArgs(args)) != nil {
		return MachineProjectIcon, nil, true
	}
	if channel == "settings:get-global" || channel == "settings:set-global" {
		if m := keyedTo(args.String(0)); m != nil {
			r, err := m.remoteCall(channel, rawArgs(args))
			return r, err, true
		}
		return nil, nil, false
	}
	if channel == "reorder-projects" {
		var paths []string
		_ = args.Bind(0, &paths)
		r, err := reorderEach(paths)
		return r, err, true
	}
	if m, rest := remoteRequest(rawArgs(args)); m != nil {
		r, err := m.remoteCall(channel, rest)
		return r, err, true
	}
	if m := owner(rawArgs(args)); m != nil {
		r, err := m.remoteCall(channel, rawArgs(args))
		return r, err, true
	}
	if !merged[channel] {
		return nil, nil, false
	}
	local, err := ipc.Invoke(channel, args)
	if err != nil {
		return nil, err, true
	}
	result := encode(local)
	for _, m := range all() {
		if m.connection() == nil {
			if projectLists[channel] {
				if kept := configFor(m.host).Projects; kept != nil {
					result = mergeLists(result, kept)
				}
			}
			continue
		}
		answer, err := m.remoteCall(channel, rawArgs(args))
		if err != nil {
			log.Warn("merge failed", "host", m.host, "channel", channel, "error", err.Error())
			continue
		}
		if projectLists[channel] {
			rememberProjects(m, answer)
		}
		result = mergeLists(result, answer)
	}
	return result, nil, true
}

func routeSend(channel string, args ipc.Args) bool {
	m := owner(rawArgs(args))
	if m == nil {
		return false
	}
	if c := m.connection(); c != nil {
		if channel == "pty:write" {
			c.send(channel, rawArgs(args))
		} else {
			c.send(channel, toRemoteArgs(m.host, rawArgs(args)))
		}
	} else {
		go m.dial(false)
	}
	return true
}

// News is what another machine's tasks, chats and Overview do, for the slices here that follow them.
type News struct {
	// Kind is "status" (a task moved), "news" (a followed chat or task's news),
	// "orchestration" (one of its Overview pushes), "linked" or "unlinked".
	Kind    string
	Host    string
	Channel string
	Args    []json.RawMessage
}

var (
	newsMu        sync.Mutex
	newsListeners []func(News)
)

// OnNews hears every machine's news, paths already named as this machine names them.
func OnNews(f func(News)) {
	newsMu.Lock()
	newsListeners = append(newsListeners, f)
	newsMu.Unlock()
}

func emit(n News) {
	newsMu.Lock()
	list := append([]func(News){}, newsListeners...)
	newsMu.Unlock()
	for _, f := range list {
		func() {
			defer func() { _ = recover() }()
			f(n)
		}()
	}
}

// Link is a connected machine, as the Overview reaches it.
type Link struct {
	Host string
	Name string
	// Overview is whether its Ouijit builds an Overview of its own.
	Overview bool
	Call     func(channel string, args ...any) (json.RawMessage, error)
}

var (
	linksMu sync.Mutex
	links   = map[string]Link{}
)

func Links() []Link {
	linksMu.Lock()
	defer linksMu.Unlock()
	out := make([]Link, 0, len(links))
	for _, l := range links {
		out = append(out, l)
	}
	return out
}

func linked(m *machine, c *conn) {
	name := configFor(m.host).Name
	if name == "" {
		name = m.host
	}
	l := Link{Host: m.host, Name: name, Overview: c.has("orchestration:watch"),
		Call: func(channel string, args ...any) (json.RawMessage, error) {
			raw := make([]json.RawMessage, len(args))
			for i, a := range args {
				raw[i], _ = json.Marshal(a)
			}
			result, err := c.invoke(channel, toRemoteArgs(m.host, raw))
			if err != nil {
				return nil, err
			}
			mu.Lock()
			roots := m.roots
			mu.Unlock()
			return toLocal(m.host, roots, result), nil
		}}
	linksMu.Lock()
	links[m.host] = l
	linksMu.Unlock()
	emit(News{Kind: "linked", Host: m.host})
}

func unlinked(host string) {
	linksMu.Lock()
	_, was := links[host]
	delete(links, host)
	linksMu.Unlock()
	if was {
		emit(News{Kind: "unlinked", Host: host})
	}
}

// Connected are the machines connected now, to ask each the same thing.
func Connected() []Link { return Links() }

var ptyChannel = regexp.MustCompile(`^pty:(?:data|exit):(.+)$`)

func (m *machine) heard(channel string, args []json.RawMessage) {
	if channel == "linear:relay" && len(args) > 0 {
		go m.relayLinear(args[0])
		return
	}
	if machineOwn[channel] {
		return
	}
	mu.Lock()
	roots := m.roots
	mu.Unlock()
	// A move comes as it is, not as news described there: it has to be heard
	// before the answer to the call that made it, as a local one is.
	if channel == "task:status" {
		emit(News{Kind: "status", Host: m.host, Channel: channel, Args: toLocalArgs(m.host, roots, args)})
		return
	}
	if channel == "chat:news" && len(args) > 0 {
		m.hearNews(args[0])
		return
	}
	if strings.HasPrefix(channel, "orchestration:") {
		emit(News{Kind: "orchestration", Host: m.host, Channel: channel, Args: toLocalArgs(m.host, roots, args)})
		return
	}
	id := ""
	if match := ptyChannel.FindStringSubmatch(channel); match != nil {
		id = match[1]
	} else if channel == "chat:event" && len(args) > 0 {
		_ = json.Unmarshal(args[0], &id)
	}
	if id != "" {
		m.set(func() { m.ids[id] = true })
	}
	if strings.HasPrefix(channel, "pty:data:") {
		push(channel, args)
		return
	}
	push(channel, toLocalArgs(m.host, roots, withLocalRequestID(m.host, args)))
}

func push(channel string, args []json.RawMessage) {
	out := make([]any, len(args))
	for i, a := range args {
		out[i] = a
	}
	ipc.Push(channel, out...)
}

// hearNews tells news once, whether it came pushed or was fetched on connecting.
func (m *machine) hearNews(raw json.RawMessage) {
	var seq struct {
		Seq float64 `json:"seq"`
	}
	_ = json.Unmarshal(raw, &seq)
	mu.Lock()
	if m.newsSeen == nil || m.newsSeen[seq.Seq] {
		mu.Unlock()
		return
	}
	m.newsSeen[seq.Seq] = true
	m.newsOrder = append(m.newsOrder, seq.Seq)
	for len(m.newsOrder) > maxSeenNews {
		delete(m.newsSeen, m.newsOrder[0])
		m.newsOrder = m.newsOrder[1:]
	}
	roots := m.roots
	mu.Unlock()
	emit(News{Kind: "news", Host: m.host, Channel: "chat:news", Args: []json.RawMessage{toLocal(m.host, roots, raw)}})
}
