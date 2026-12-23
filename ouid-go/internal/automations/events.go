package automations

import (
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/api"
	"github.com/ouijit/ouijit/ouid-go/internal/sessions"
)

type event struct {
	On      string
	Project string
	// Key is its own id, so a second report of the same thing is a duplicate.
	Key     string
	Words   string
	To      string
	Hook    string
	Change  string
	Mine    bool
	Details map[string]any
	Caller  *Caller
}

func (f Trigger) hears(e event) bool {
	return f.Kind == "event" && f.On == e.On &&
		(f.Project == "" || f.Project == e.Project) &&
		(f.To == "" || f.To == e.To) &&
		(f.Hook == "" || f.Hook == e.Hook) &&
		(f.Change == "" || f.Change == e.Change) &&
		(!f.Mine || e.Mine)
}

func raise(e event) {
	for _, d := range listDefinitions() {
		if d.State != "active" {
			continue
		}
		heard := false
		for _, t := range d.Triggers {
			heard = heard || t.hears(e)
		}
		if !heard {
			continue
		}
		body := map[string]any{"event": e.On, "project": e.Project}
		for k, v := range e.Details {
			body[k] = v
		}
		b, _ := json.Marshal(body)
		payload := string(b)
		_, _ = deliver(d, delivery{Source: "event", Key: e.Key, Words: e.Words, Payload: &payload, Caller: e.Caller},
			time.Now())
	}
}

// Calls in flight that write tasks, by project, so a move a task:status push
// reports names who made it: the push comes while the call is answered.
var inFlight = struct {
	sync.Mutex
	calls map[*api.Request]bool
}{calls: map[*api.Request]bool{}}

func trackTaskCalls(r *api.Request, _ *api.Route) func(any) {
	if len(r.Segments) == 0 || r.Segments[0] != "tasks" || r.Method == "GET" {
		return nil
	}
	inFlight.Lock()
	inFlight.calls[r] = true
	inFlight.Unlock()
	return func(any) { forgetCall(r) }
}

func forgetCall(r *api.Request) {
	inFlight.Lock()
	delete(inFlight.calls, r)
	inFlight.Unlock()
}

// moverOf is the caller of the call in flight that moved the task: the one
// naming it, else the only one writing tasks in its project.
func moverOf(project string, taskNumber int) *Caller {
	inFlight.Lock()
	var naming, inProject []*api.Request
	for r := range inFlight.calls {
		if r.Query.Get("project") != project || r.Caller.Forwarded {
			continue
		}
		inProject = append(inProject, r)
		if len(r.Segments) > 1 && r.Segments[1] == strconv.Itoa(taskNumber) {
			naming = append(naming, r)
		}
	}
	inFlight.Unlock()
	switch {
	case len(naming) == 1:
		return callerOf(naming[0].Caller.PtyID)
	case len(naming) == 0 && len(inProject) == 1:
		return callerOf(inProject[0].Caller.PtyID)
	}
	return nil
}

type taskStatusChange struct {
	ProjectPath string `json:"projectPath"`
	TaskNumber  int    `json:"taskNumber"`
	From        string `json:"from"`
	To          string `json:"to"`
}

func taskMoved(c taskStatusChange) {
	caller := moverOf(c.ProjectPath, c.TaskNumber)
	heard <- func() {
		raise(event{
			On:      "task-moved",
			Project: c.ProjectPath,
			Key:     fmt.Sprintf("%s/T-%d:%s:%d", projectName(c.ProjectPath), c.TaskNumber, c.To, time.Now().UnixMilli()),
			Words:   fmt.Sprintf("T-%d moved to %s", c.TaskNumber, columnWords[c.To]),
			To:      c.To,
			Details: map[string]any{"task": c.TaskNumber, "from": c.From, "to": c.To},
			Caller:  caller,
		})
	}
}

// hookFailed is a hook that failed on a card, as the window running it says.
func hookFailed(projectPath string, taskNumber *int, hook, label string, exitCode *int) {
	on := label
	if taskNumber != nil {
		on = fmt.Sprintf("T-%d", *taskNumber)
	}
	title := hook
	if hook != "" {
		title = strings.ToUpper(hook[:1]) + hook[1:]
	}
	raise(event{
		On:      "hook-failed",
		Project: projectPath,
		Key:     fmt.Sprintf("%s/%s:%s:%d", projectName(projectPath), on, hook, time.Now().UnixMilli()),
		Words:   title + " hook failed on " + on,
		Hook:    hook,
		Details: map[string]any{"task": taskNumber, "hook": hook, "card": label, "exitCode": exitCode},
	})
}

type chatEvent struct {
	Seq   int64 `json:"seq"`
	Event struct {
		Type  string `json:"type"`
		Patch struct {
			Status       string `json:"status"`
			StatusDetail string `json:"statusDetail"`
		} `json:"patch"`
		Node struct {
			Kind   string `json:"kind"`
			Status string `json:"status"`
			ID     string `json:"id"`
			Title  string `json:"title"`
		} `json:"node"`
	} `json:"event"`
}

var chatStatus = struct {
	sync.Mutex
	last map[string]string
}{last: map[string]string{}}

func busy(status string) bool { return status == "running" || status == "awaiting" }

func heardChat(sessionID string, e chatEvent) {
	if e.Event.Type == "session" && e.Event.Patch.Status != "" {
		watch(sessionID, e.Event.Patch.Status, e.Event.Patch.StatusDetail)
	}
	// Chat's conversations have no project, and a run waking runs would feed itself.
	if ChatRole(sessionID) != "card" {
		return
	}
	s, _ := sessions.Get(sessionID)
	who := s.Label
	if s.TaskID != nil {
		who = fmt.Sprintf("T-%d", *s.TaskID)
	} else if who == "" {
		who = "A chat"
	}
	switch {
	case e.Event.Type == "session" && e.Event.Patch.Status != "":
		chatStatus.Lock()
		before := chatStatus.last[sessionID]
		chatStatus.last[sessionID] = e.Event.Patch.Status
		chatStatus.Unlock()
		if !busy(before) || e.Event.Patch.Status != "idle" {
			return
		}
		raise(event{
			On:      "turn-ended",
			Project: s.ProjectPath,
			Key:     fmt.Sprintf("%s/%s:turn:%d", projectName(s.ProjectPath), sessionID, e.Seq),
			Words:   who + " finished a turn",
			Details: map[string]any{"task": s.TaskID, "chat": sessionID},
			Caller:  callerOf(sessionID),
		})
	case e.Event.Type == "node" && e.Event.Node.Kind == "request" && e.Event.Node.Status == "pending":
		n := e.Event.Node
		raise(event{
			On:      "asked",
			Project: s.ProjectPath,
			Key:     fmt.Sprintf("%s/%s:ask:%s", projectName(s.ProjectPath), sessionID, n.ID),
			Words:   who + " asked: " + n.Title,
			Details: map[string]any{"task": s.TaskID, "chat": sessionID, "request": n.ID, "title": n.Title},
			Caller:  callerOf(sessionID),
		})
	}
}

// heard runs what pushes set going in the order they came, apart from the
// pusher, which may hold locks a run finishing would take.
var heard = make(chan func(), 1024)

func hearInOrder() {
	for f := range heard {
		f()
	}
}

// heardPush is ouid's own pushes, as they go to the window.
func heardPush(channel string, args []any) {
	switch channel {
	case "task:status":
		var c taskStatusChange
		if len(args) > 0 && remarshal(args[0], &c) == nil && c.ProjectPath != "" {
			taskMoved(c)
		}
	case "chat:event":
		if len(args) < 2 {
			return
		}
		id, _ := args[0].(string)
		var e chatEvent
		if id != "" && remarshal(args[1], &e) == nil {
			heard <- func() { heardChat(id, e) }
		}
	}
}

func remarshal(from, to any) error {
	b, err := json.Marshal(from)
	if err != nil {
		return err
	}
	return json.Unmarshal(b, to)
}
