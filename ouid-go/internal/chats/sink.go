package chats

import (
	"github.com/ouijit/ouijit/ouid-go/internal/chats/agent"
)

// sink is a driver's view of its session.
type sink struct {
	h     *Host
	s     *session
	login string
}

func (k *sink) Node(n agent.Node) {
	h, s := k.h, k.s
	h.mu.Lock()
	if k.login != "" && n.Kind() == "notice" && n.Str("level") == "error" && loggedOut.MatchString(n.Str("text")) {
		s.patchL(agent.Patch{"agentLogin": k.login})
	}
	if r, ok := s.info["retrying"]; ok && r != nil {
		s.patchL(agent.Patch{"retrying": nil})
	}
	s.nodeL(restamped(s.nodes, n))
	compacting := s.info["compacting"]
	h.mu.Unlock()
	if n.Kind() == "compaction" && compacting != nil && compacting != false {
		k.Session(agent.Patch{"status": "idle"})
	}
}

func (k *sink) Append(id, field, delta string) {
	k.h.mu.Lock()
	defer k.h.mu.Unlock()
	if r, ok := k.s.info["retrying"]; ok && r != nil {
		k.s.patchL(agent.Patch{"retrying": nil})
	}
	k.s.emitL(map[string]any{"type": "append", "id": id, "field": field, "delta": delta})
}

func (k *sink) Remove(ids []string) {
	if len(ids) == 0 {
		return
	}
	k.h.mu.Lock()
	defer k.h.mu.Unlock()
	k.s.removeL(ids)
}

func (k *sink) Read(id string) {
	k.h.mu.Lock()
	defer k.h.mu.Unlock()
	k.s.readL(id)
}

func truthy(v any) bool {
	switch t := v.(type) {
	case nil:
		return false
	case bool:
		return t
	case float64:
		return t != 0
	case int64:
		return t != 0
	case string:
		return t != ""
	}
	return true
}

func (k *sink) Session(incoming agent.Patch) {
	h, s := k.h, k.s
	h.mu.Lock()
	patch := agent.Patch{}
	for key, v := range incoming {
		patch[key] = v
	}
	if commands, ok := incoming["commands"]; ok && s.driver != nil {
		patch["commands"] = withConversationCommands(commands, s.driver)
	}
	wasBusy := s.busyL()
	if patch["status"] == "running" && len(s.asks) > 0 {
		patch["status"] = "awaiting"
	}
	status, hasStatus := patch["status"].(string)
	ended := hasStatus && status != "running" && status != "awaiting"
	if ended {
		if truthy(s.info["stopping"]) {
			patch["stopping"] = false
		}
		if truthy(s.info["compacting"]) {
			patch["compacting"] = nil
		}
		if truthy(s.info["retrying"]) {
			patch["retrying"] = nil
		}
	} else if status == "running" && truthy(s.info["agentLogin"]) {
		patch["agentLogin"] = agent.Unset
	}
	s.patchL(patch)
	if status == "exited" || status == "error" {
		for _, n := range settled(s.nodes) {
			s.nodeL(n)
		}
	}
	turnEnded := wasBusy && status == "idle"
	relaunch := false
	if turnEnded {
		for i := range s.unread {
			s.unread[i].turnEnded = true
		}
		relaunch = s.relaunchPending
	}
	h.mu.Unlock()
	if turnEnded {
		go func() {
			if relaunch {
				h.relaunch(s)
			}
			h.endTurn(s)
		}()
	}
}

func (k *sink) Ask(request agent.Node) agent.Answer {
	h, s := k.h, k.s
	h.mu.Lock()
	n := request.With(map[string]any{"kind": "request", "status": "pending", "createdAt": agent.Now()})
	ch := make(chan agent.Answer, 1)
	s.asks[n.ID()] = ch
	s.nodeL(n)
	if s.info.Status() == "running" {
		s.patchL(agent.Patch{"status": "awaiting"})
	}
	h.mu.Unlock()
	return <-ch
}

func (k *sink) History(nodes []agent.Node) {
	if len(nodes) == 0 {
		return
	}
	h, s := k.h, k.s
	h.mu.Lock()
	defer h.mu.Unlock()
	incoming := map[string]bool{}
	for _, n := range nodes {
		incoming[n.ID()] = true
	}
	overlap := -1
	for i, n := range s.nodes {
		if incoming[n.ID()] {
			overlap = i
			break
		}
	}
	start := 0
	if nodes[0].Kind() == "compaction" {
		start = overlap
		if overlap == -1 {
			start = len(s.nodes)
		}
	}
	covered := append([]agent.Node{}, s.nodes[start:]...)
	merged := mergedHistory(covered, nodes)
	kept := map[string]bool{}
	for _, n := range merged {
		kept[n.ID()] = true
	}
	var stale []string
	var remaining []agent.Node
	for _, n := range covered {
		if kept[n.ID()] {
			remaining = append(remaining, n)
		} else {
			stale = append(stale, n.ID())
		}
	}
	if len(stale) > 0 {
		s.removeL(stale)
	}
	inOrder := 0
	for inOrder < len(remaining) && remaining[inOrder].ID() == merged[inOrder].ID() {
		inOrder++
	}
	var moved []string
	for _, n := range remaining[inOrder:] {
		moved = append(moved, n.ID())
	}
	if len(moved) > 0 {
		s.removeL(moved)
	}
	for _, n := range merged {
		s.nodeL(n)
	}
}

func (k *sink) Reset() {
	k.h.mu.Lock()
	defer k.h.mu.Unlock()
	s := k.s
	s.queued = nil
	s.queuedCommands = map[string]func() error{}
	s.unread = nil
	if len(s.nodes) > 0 {
		var ids []string
		for _, n := range s.nodes {
			ids = append(ids, n.ID())
		}
		s.removeL(ids)
	}
}

func (k *sink) Log(message string, kv ...any) {
	log.Info(message, append([]any{"id", k.s.row.id}, kv...)...)
}

func (k *sink) Relaunch() {
	k.h.mu.Lock()
	busy := k.s.busyL()
	if busy {
		k.s.relaunchPending = true
	}
	k.h.mu.Unlock()
	if !busy {
		go k.h.relaunch(k.s)
	}
}

// restamped: a node a driver sends again keeps when it first appeared; a thought or a step gets when it finished.
func restamped(nodes []agent.Node, n agent.Node) agent.Node {
	var before agent.Node
	for _, o := range nodes {
		if o.ID() == n.ID() {
			before = o
			break
		}
	}
	if before == nil {
		return n
	}
	timed := func(x agent.Node) bool { return x.Kind() == "reasoning" || x.Kind() == "tool_call" }
	going := func(x agent.Node) bool { return x.Str("status") == "running" || x.Str("status") == "pending" }
	if timed(n) && timed(before) && !going(n) {
		fields := map[string]any{"createdAt": before["createdAt"]}
		if going(before) {
			fields["endedAt"] = agent.Now()
		} else if e, ok := before["endedAt"]; ok {
			fields["endedAt"] = e
		}
		return n.With(fields)
	}
	return n.With(map[string]any{"createdAt": before["createdAt"]})
}

var ouijitKinds = map[string]bool{"notice": true, "request": true, "ask": true}

// mergedHistory is the transcript an agent's record gives, in its order and
// under its ids, keeping what only Ouijit knew: its own nodes stay after the
// node they followed, and a message matched by text keeps when it was sent.
func mergedHistory(stored, record []agent.Node) []agent.Node {
	ids := map[string]bool{}
	for _, n := range record {
		ids[n.ID()] = true
	}
	byID := map[string]agent.Node{}
	for _, n := range stored {
		byID[n.ID()] = n
	}
	var unmatched []agent.Node
	for _, n := range stored {
		if !ids[n.ID()] && (n.Kind() == "user_message" || n.Kind() == "compaction") {
			unmatched = append(unmatched, n)
		}
	}
	matchedAt := map[string]int{}
	merged := make([]agent.Node, len(record))
	for index, n := range record {
		before, ok := byID[n.ID()]
		if !ok && (n.Kind() == "user_message" || n.Kind() == "compaction") {
			for at, other := range unmatched {
				if other.Kind() == n.Kind() && (n.Kind() != "user_message" || other.Str("text") == n.Str("text")) {
					before, ok = other, true
					unmatched = append(unmatched[:at], unmatched[at+1:]...)
					break
				}
			}
		}
		if !ok {
			merged[index] = n
			continue
		}
		matchedAt[before.ID()] = index
		merged[index] = carried(before, n)
	}
	following := map[int][]agent.Node{}
	placed := map[int]bool{}
	last := -1
	for at, n := range stored {
		index, matched := matchedAt[n.ID()]
		previous, prevMatched := -1, true
		if at > 0 {
			previous, prevMatched = matchedAt[stored[at-1].ID()]
		}
		switch {
		case matched && n.Kind() == "compaction" && prevMatched:
			placed[index] = true
			following[previous] = append(following[previous], merged[index])
		case matched:
			last = index
		case ouijitKinds[n.Kind()] && !ids[n.ID()]:
			following[last] = append(following[last], n)
		}
	}
	out := append([]agent.Node{}, following[-1]...)
	for index, n := range merged {
		if !placed[index] {
			out = append(out, n)
		}
		out = append(out, following[index]...)
	}
	return out
}

func carried(before, n agent.Node) agent.Node {
	if n.Kind() == "user_message" && before.Kind() == "user_message" {
		fields := map[string]any{"createdAt": before["createdAt"]}
		if a, _ := n["attachments"].([]any); len(a) == 0 {
			fields["attachments"] = before["attachments"]
		}
		for _, key := range []string{"wake", "notes", "from"} {
			if v, ok := before[key]; ok && truthy(v) {
				fields[key] = v
			}
		}
		return n.With(fields)
	}
	if n.Kind() == "reasoning" && before.Kind() == "reasoning" {
		if e, ok := before["endedAt"]; ok {
			ended := e
			if ne, ok := n["endedAt"]; ok {
				ended = ne
			}
			return n.With(map[string]any{"createdAt": before["createdAt"], "endedAt": ended})
		}
	}
	return n.With(map[string]any{"createdAt": before["createdAt"]})
}
