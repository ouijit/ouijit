package automations

import (
	"encoding/json"
	"math"
	"path/filepath"
	"strconv"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/api"
	"github.com/ouijit/ouijit/ouid-go/internal/core"
	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
)

// A payload of 256 KB, escaped into JSON, with room for the rest of the body.
const maxTriggerBytes = 2 * 1024 * 1024

func init() {
	registerIPC()
	registerRoutes()
	api.Before(trackTaskCalls)
	api.After(recordRunOnTask)
	core.AtRecover(start)
	core.AtStop(40, func(core.How) {
		stopScheduler()
		stopAllKept()
		stopRunner()
		stopEndpoints()
	})
}

func start() {
	lendProjects()
	endInterrupted()
	startAwakeClock(checkLimits, func() { resumePending(allIDs()) })
	go hearInOrder()
	ipc.Tap(heardPush)
	syncEndpoints()
	syncKept()
	resetScheduler()
	resumePending(allIDs())
	pruneTranscripts()
	go func() {
		for range time.Tick(time.Hour) {
			pruneTranscripts()
		}
	}()
}

func createCall(body map[string]any, caller *Caller) (any, error) {
	in, err := inputFrom(body)
	if err != nil {
		return nil, err
	}
	trial := truthy(body["trial"])
	d, err := createAutomation(in, truthy(body["paused"]), trial)
	if err != nil {
		return nil, err
	}
	if trial {
		_, _ = deliver(d, delivery{Source: "manual", Key: "trial:" + newUUID(), Words: "Trial run", Caller: caller},
			time.Now())
	}
	return withNewSecret(d)
}

func truthy(v any) bool {
	switch x := v.(type) {
	case bool:
		return x
	case string:
		return x != ""
	case float64:
		return x != 0
	}
	return v != nil
}

func editCall(id string, body map[string]any) (any, error) {
	in, err := inputFrom(body)
	if err != nil {
		return nil, err
	}
	d, err := editAutomation(id, in)
	if err != nil {
		return nil, err
	}
	return withNewSecret(d)
}

// withNewSecret gives a URL just turned on its secret, shown in this answer alone.
func withNewSecret(d *Definition) (View, error) {
	view := viewOf(d)
	e := d.endpoint()
	if e == nil || e.URL == "" || getState(d.ID).SecretHash != nil {
		return view, nil
	}
	s, err := rotateSecret(d.ID)
	if err != nil {
		return view, err
	}
	view.Secret = s["secret"]
	return view, nil
}

func confirmCall(id string, body map[string]any) (any, error) {
	d, err := requireDefinition(id)
	if err != nil {
		return nil, err
	}
	if d.State != "draft" {
		return nil, api.Errorf(400, "%s is not a draft", id)
	}
	state := "active"
	if truthy(body["paused"]) {
		state = "paused"
	}
	if d, err = setStoredState(id, state); err != nil {
		return nil, err
	}
	return viewOf(d), nil
}

func pauseCall(id string) (any, error) {
	d, err := requireDefinition(id)
	if err != nil {
		return nil, err
	}
	if d.State == "draft" {
		return nil, api.Errorf(400, "%s is a draft: create it first", id)
	}
	if waitingRun(id) != nil {
		stopRun(id, "Paused while waiting on you")
	}
	if d, err = setStoredState(id, "paused"); err != nil {
		return nil, err
	}
	return viewOf(d), nil
}

func resumeCall(id string) (any, error) {
	d, err := requireDefinition(id)
	if err != nil {
		return nil, err
	}
	if d.State == "draft" {
		return nil, api.Errorf(400, "%s is a draft: create it first", id)
	}
	if d, err = setStoredState(id, "active"); err != nil {
		return nil, err
	}
	resumePending([]string{id})
	return viewOf(d), nil
}

// runNowCall runs it in any state but running; a paused one stays paused.
func runNowCall(id string, text string, caller *Caller) (any, error) {
	d, err := requireDefinition(id)
	if err != nil {
		return nil, err
	}
	if isRunning(id) && d.State != "draft" {
		return nil, api.Errorf(409, "%s is running", id)
	}
	in := delivery{Source: "manual", Words: "Run now", Caller: caller}
	if text != "" {
		in.Payload = &text
	}
	return deliver(d, in, time.Now())
}

func triggerCall(id string, body map[string]any, source, header string, caller *Caller) (triggerResult, error) {
	d, err := requireDefinition(id)
	if err != nil {
		return triggerResult{}, err
	}
	if d.State == "draft" {
		return triggerResult{}, api.Errorf(404, "No automation %s", id)
	}
	var payload *string
	switch p := body["payload"].(type) {
	case nil:
	case string:
		payload = &p
	default:
		b, _ := json.Marshal(p)
		s := string(b)
		payload = &s
	}
	key, _ := body["id"].(string)
	if key == "" {
		key = header
	}
	words := "CLI"
	if source == "url" {
		words = "URL"
	}
	return deliver(d, delivery{Source: source, Key: callKey(key, payload), Words: words, Payload: payload,
		Caller: caller}, time.Now())
}

func logsCall(id string, r *api.Request) (any, error) {
	limit := 50
	if n, err := strconv.ParseFloat(r.Query.Get("limit"), 64); err == nil && n != 0 && !math.IsNaN(n) {
		limit = int(n)
	}
	limit = min(limit, 1000)
	if run := r.Query.Get("run"); run != "" {
		return transcriptOf(id, run)
	}
	if r.Query.Has("deliveries") {
		return deliveriesOf(id, limit)
	}
	if r.Query.Has("kept") {
		return keptLog(id, limit)
	}
	return runsOf(id, limit, nil)
}

func callerOfRequest(r *api.Request) *Caller {
	if r.Caller.Forwarded {
		return nil
	}
	return callerOf(r.Caller.PtyID)
}

func registerRoutes() {
	read := api.Sandboxed(api.Read)
	api.Handle("GET", "automations", func(r *api.Request) (any, error) {
		return listAutomations(r.Query.Get("project"), r.Query.Has("standalone")), nil
	}, read)
	api.Handle("POST", "automations", func(r *api.Request) (any, error) {
		created, err := createCall(r.Body, callerOfRequest(r))
		if err != nil {
			return nil, err
		}
		if id := r.Caller.PtyID; id != "" && ChatRole(id) != "" {
			Follow(id, automationKey(created.(View).ID))
		}
		return created, nil
	}, api.Mutating())
	api.Handle("GET", "automations/:id", func(r *api.Request) (any, error) {
		d, err := requireDefinition(r.Params["id"])
		if err != nil {
			return nil, err
		}
		return viewOf(d), nil
	}, read)
	api.Handle("PATCH", "automations/:id", func(r *api.Request) (any, error) {
		return editCall(r.Params["id"], r.Body)
	}, api.Mutating())
	api.Handle("DELETE", "automations/:id", func(r *api.Request) (any, error) {
		deleted, err := deleteAutomation(r.Params["id"])
		if err == nil {
			Unfollow(automationKey(r.Params["id"]))
		}
		return deleted, err
	}, api.Mutating())
	api.Handle("POST", "automations/:id/create", func(r *api.Request) (any, error) {
		return confirmCall(r.Params["id"], r.Body)
	}, api.Mutating())
	api.Handle("POST", "automations/:id/pause", func(r *api.Request) (any, error) {
		return pauseCall(r.Params["id"])
	}, api.Mutating())
	api.Handle("POST", "automations/:id/dismiss", func(r *api.Request) (any, error) {
		return seeAutomation(r.Params["id"])
	}, api.Mutating())
	api.Handle("POST", "automations/:id/resume", func(r *api.Request) (any, error) {
		return resumeCall(r.Params["id"])
	}, api.Mutating())
	api.Handle("POST", "automations/:id/run", func(r *api.Request) (any, error) {
		text, _ := r.Body["text"].(string)
		return runNowCall(r.Params["id"], text, callerOfRequest(r))
	}, api.Mutating())
	api.Handle("POST", "automations/:id/trigger", func(r *api.Request) (any, error) {
		return triggerCall(r.Params["id"], r.Body, "cli", "", callerOfRequest(r))
	}, api.Mutating(), read, api.MaxBody(maxTriggerBytes))
	api.Handle("GET", "automations/:id/logs", func(r *api.Request) (any, error) {
		return logsCall(r.Params["id"], r)
	}, read)
	api.Handle("POST", "automations/:id/secret", func(r *api.Request) (any, error) {
		return rotateSecret(r.Params["id"])
	}, api.Mutating())
}

// idOf is an automation's id by its folder; another machine's arrives as its path there.
func idOf(a ipc.Args, i int) string { return filepath.Base(a.String(i)) }

func registerIPC() {
	ipc.Handle("automations:list", func(ipc.Args) (any, error) { return listAutomations("", false), nil })
	ipc.Handle("automations:get", func(a ipc.Args) (any, error) {
		d, err := requireDefinition(idOf(a, 0))
		if err != nil {
			return nil, err
		}
		return viewOf(d), nil
	})
	ipc.Handle("automations:runs", func(a ipc.Args) (any, error) {
		limit := 50
		if !a.IsNull(1) {
			limit = int(a.Int(1))
		}
		var before *string
		if !a.IsNull(2) {
			s := a.String(2)
			before = &s
		}
		return runsOf(idOf(a, 0), limit, before)
	})
	ipc.Handle("automations:skipped", func(a ipc.Args) (any, error) {
		var since *int64
		if !a.IsNull(1) {
			n := a.Int(1)
			since = &n
		}
		return skippedOf(idOf(a, 0), since)
	})
	ipc.Handle("automations:seen", func(a ipc.Args) (any, error) {
		_, err := seeAutomation(idOf(a, 0))
		return nil, err
	})
	ipc.Handle("automations:create", func(a ipc.Args) (any, error) {
		body := map[string]any{}
		_ = a.Bind(0, &body)
		return createCall(body, nil)
	})
	ipc.Handle("automations:edit", func(a ipc.Args) (any, error) {
		body := map[string]any{}
		_ = a.Bind(1, &body)
		return editCall(idOf(a, 0), body)
	})
	ipc.Handle("automations:confirm", func(a ipc.Args) (any, error) { return confirmCall(idOf(a, 0), nil) })
	ipc.Handle("automations:pause", func(a ipc.Args) (any, error) { return pauseCall(idOf(a, 0)) })
	ipc.Handle("automations:resume", func(a ipc.Args) (any, error) { return resumeCall(idOf(a, 0)) })
	ipc.Handle("automations:run", func(a ipc.Args) (any, error) { return runNowCall(idOf(a, 0), "", nil) })
	ipc.Handle("automations:delete", func(a ipc.Args) (any, error) {
		_, err := deleteAutomation(idOf(a, 0))
		return nil, err
	})
	ipc.Handle("automations:rotate-secret", func(a ipc.Args) (any, error) { return rotateSecret(idOf(a, 0)) })
	ipc.Handle("automations:set-notes", func(a ipc.Args) (any, error) {
		return nil, setNotes(idOf(a, 0), a.String(1))
	})
	ipc.Handle("automations:restore-notes", func(a ipc.Args) (any, error) {
		return nil, restoreNotes(idOf(a, 0), a.String(1))
	})
	ipc.Handle("automations:hook-failed", func(a ipc.Args) (any, error) {
		var taskNumber, exitCode *int
		if !a.IsNull(1) {
			n := int(a.Int(1))
			taskNumber = &n
		}
		if !a.IsNull(4) {
			n := int(a.Int(4))
			exitCode = &n
		}
		hookFailed(a.String(0), taskNumber, a.String(2), a.String(3), exitCode)
		return nil, nil
	})
}

// recordRunOnTask records the run on a task an automation run's agent or command creates or starts.
func recordRunOnTask(r *api.Request, _ *api.Route, result any) {
	s := r.Segments
	if r.Method != "POST" || len(s) == 0 || s[0] != "tasks" {
		return
	}
	creating := len(s) == 1 || s[1] == "start"
	starting := (len(s) == 2 && s[1] == "start") || (len(s) == 3 && s[2] == "start")
	if !creating && !starting {
		return
	}
	var done struct {
		Success bool `json:"success"`
		Task    *struct {
			TaskNumber *int `json:"taskNumber"`
		} `json:"task"`
	}
	if remarshal(result, &done) != nil || !done.Success || done.Task == nil || done.Task.TaskNumber == nil {
		return
	}
	c := callerOfRequest(r)
	if c == nil || c.Run == nil {
		return
	}
	project := r.Query.Get("project")
	if creating {
		setTaskRun(project, *done.Task.TaskNumber, "created_by_run", *c.Run)
	}
	if starting {
		setTaskRun(project, *done.Task.TaskNumber, "started_by_run", *c.Run)
	}
}
