package machines

import (
	"encoding/json"
	"fmt"
	"net/url"
	"strings"

	"github.com/ouijit/ouijit/ouid-go/internal/api"
	"github.com/ouijit/ouijit/ouid-go/internal/auth"
	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
)

// forwardedCall is an API call one ouid hands another, which answers it with the host's authority there.
type forwardedCall struct {
	Method      string         `json:"method"`
	Segments    []string       `json:"segments"`
	Query       [][2]string    `json:"query"`
	Body        map[string]any `json:"body"`
	FromSandbox *fromSandbox   `json:"fromSandbox,omitempty"`
}

type fromSandbox struct {
	Scope string `json:"scope"`
}

type forwardedAnswer struct {
	Status int             `json:"status"`
	Data   json.RawMessage `json:"data"`
}

func queryPairs(q url.Values) [][2]string {
	out := [][2]string{}
	for k, vs := range q {
		for _, v := range vs {
			out = append(out, [2]string{k, v})
		}
	}
	return out
}

func callOf(r *api.Request) forwardedCall {
	body := r.Body
	if body == nil {
		body = map[string]any{}
	}
	call := forwardedCall{Method: r.Method, Segments: r.Segments, Query: queryPairs(r.Query), Body: body}
	if r.Caller.Sandboxed {
		call.FromSandbox = &fromSandbox{Scope: string(r.Caller.Scope)}
	}
	return call
}

func forwardAPI(m *machine, call forwardedCall) forwardedAnswer {
	m.dial(false)
	if m.connection() == nil {
		b, _ := json.Marshal(map[string]string{"error": m.host + " is not connected"})
		return forwardedAnswer{Status: 503, Data: b}
	}
	arg, _ := json.Marshal(call)
	raw, err := m.remoteCall("ouid:api", []json.RawMessage{arg})
	if err != nil {
		b, _ := json.Marshal(map[string]string{"error": err.Error()})
		return forwardedAnswer{Status: 502, Data: b}
	}
	var answer forwardedAnswer
	_ = json.Unmarshal(raw, &answer)
	var inner struct {
		Data json.RawMessage `json:"data"`
	}
	if json.Unmarshal(answer.Data, &inner) == nil && inner.Data != nil {
		learnIDs(m, inner.Data)
	}
	return answer
}

// keptHereRoutes are about the caller rather than what it names: what Chat
// follows, and what it asks the user to run, stay on the machine the caller is on.
var keptHereRoutes = map[string]bool{"following": true, "ask": true}

// listedAcross are listings a call from here answers for every machine, as the window shows them.
var listedAcross = map[string]bool{"GET terminals": true, "GET chats": true, "GET projects": true, "GET automations": true}

func requestValues(r *api.Request) []any {
	values := []any{}
	for _, s := range r.Segments {
		values = append(values, s)
	}
	for _, vs := range r.Query {
		for _, v := range vs {
			values = append(values, v)
		}
	}
	return append(values, map[string]any(r.Body))
}

func elsewhere(r *api.Request, route *api.Route) (int, json.RawMessage, bool) {
	if len(route.Pattern) > 0 && keptHereRoutes[route.Pattern[0]] {
		return 0, nil, false
	}
	m := named(requestValues(r))
	if m == nil {
		return 0, nil, false
	}
	if r.Method == "PUT" && r.Path() == "projects/icon" {
		b, _ := json.Marshal(map[string]any{"error": MachineProjectIcon["error"]})
		return 400, b, true
	}
	answer := forwardAPI(m, callOf(r))
	return answer.Status, answer.Data, true
}

func widen(r *api.Request, result any) any {
	if r.Caller.Scope != auth.Host || r.Caller.Forwarded || !listedAcross[r.Method+" "+r.Path()] {
		return result
	}
	extra := listAcross(callOf(r))
	if len(extra) == 0 {
		return result
	}
	var rows []any
	if v, ok := decode(encode(result)); ok {
		rows, _ = v.([]any)
	}
	return append(rows, extra...)
}

// listAcross is what each connected machine lists for the same call.
func listAcross(call forwardedCall) []any {
	var out []any
	for _, m := range all() {
		if m.connection() == nil {
			continue
		}
		answer := forwardAPI(m, call)
		if answer.Status != 200 {
			continue
		}
		var inner struct {
			Data json.RawMessage `json:"data"`
		}
		if json.Unmarshal(answer.Data, &inner) != nil {
			continue
		}
		if v, ok := decode(inner.Data); ok {
			if list, ok := v.([]any); ok {
				out = append(out, list...)
			}
		}
	}
	return out
}

// GetFrom is what the machine one of values names answers to a GET of
// segments: handled false when none names another machine, nil data when it
// has no such thing.
func GetFrom(values []any, segments []string, query [][2]string) (data json.RawMessage, handled bool, err error) {
	m := named(values)
	if m == nil {
		return nil, false, nil
	}
	if m.connection() == nil {
		return nil, true, fmt.Errorf("%s is not connected", m.host)
	}
	if query == nil {
		query = [][2]string{}
	}
	answer := forwardAPI(m, forwardedCall{Method: "GET", Segments: segments, Query: query, Body: map[string]any{}})
	var body struct {
		Data  json.RawMessage `json:"data"`
		Error string          `json:"error"`
	}
	_ = json.Unmarshal(answer.Data, &body)
	switch answer.Status {
	case 200:
		return body.Data, true, nil
	case 404:
		return nil, true, nil
	}
	if body.Error == "" {
		body.Error = m.host + " did not answer"
	}
	return nil, true, fmt.Errorf("%s", body.Error)
}

// Named is the host of the machine whose path or session any of values names, or "".
func Named(values ...any) string {
	if m := named(values); m != nil {
		return m.host
	}
	return ""
}

// CreateProjectOn has a machine's own ouid make a project in its projects folder.
func CreateProjectOn(name, project string, sandboxScope string) (json.RawMessage, error) {
	host, err := machineHost(name)
	if err != nil {
		return nil, err
	}
	m := named([]any{remotePath(host, "/")})
	if m == nil {
		mu.Lock()
		m = machines[host]
		mu.Unlock()
	}
	if m == nil {
		return nil, api.Errorf(503, "%s is not connected", host)
	}
	call := forwardedCall{Method: "POST", Segments: []string{"projects"}, Query: [][2]string{}, Body: map[string]any{"name": project}}
	if sandboxScope != "" {
		call.FromSandbox = &fromSandbox{Scope: sandboxScope}
	}
	answer := forwardAPI(m, call)
	var body struct {
		Data  json.RawMessage `json:"data"`
		Error string          `json:"error"`
	}
	_ = json.Unmarshal(answer.Data, &body)
	if answer.Status != 200 {
		if body.Error == "" {
			body.Error = host + " did not answer"
		}
		return nil, api.Errorf(answer.Status, "%s", body.Error)
	}
	return body.Data, nil
}

// machineHost is a machine by the name it shows under, or its host.
func machineHost(name string) (string, error) {
	list := machineList()
	for _, m := range list {
		if m.Name == name {
			return m.Host, nil
		}
	}
	for _, m := range list {
		if m.Host == name {
			return m.Host, nil
		}
	}
	return "", api.Errorf(404, "No machine named %s", name)
}

func machineAfter(host string, list []info) any {
	for _, m := range list {
		if m.Host == host {
			return m
		}
	}
	return map[string]any{"host": host, "removed": true}
}

func cancelMachine(host string) ([]info, error) {
	for _, m := range machineList() {
		if m.Host != host {
			continue
		}
		if m.Adding != nil {
			return cancelAdd(host), nil
		}
		if m.UpdatingTo != "" {
			return cancelUpdate(host)
		}
		return nil, api.Errorf(409, "%s is neither being added nor updating", m.Name)
	}
	return nil, api.Errorf(409, "%s is neither being added nor updating", host)
}

var machineActions = map[string]func(string) ([]info, error){
	"install":       installMachine,
	"reconnect":     connectMachine,
	"trust":         trustMachine,
	"retry-sandbox": retrySandbox,
	"cancel":        cancelMachine,
}

func registerRoutes() {
	api.Handle("GET", "machines", func(*api.Request) (any, error) { return machineList(), nil })
	api.Handle("GET", "machines/ssh-hosts", func(*api.Request) (any, error) { return sshHostTargets(), nil })
	api.Handle("POST", "machines", func(r *api.Request) (any, error) {
		target, ok := r.Body["target"].(string)
		if !ok || strings.TrimSpace(target) == "" {
			return nil, api.Errorf(400, "Missing target")
		}
		name := ""
		if v, set := r.Body["name"]; set && v != nil {
			s, ok := v.(string)
			if !ok {
				return nil, api.Errorf(400, "name must be a string")
			}
			name = s
		}
		host := parseMachineTarget(target)
		if host == "" {
			return nil, api.Errorf(400, "Give a host, like gpu-server or user@host:2222")
		}
		list, err := addMachine(target, name)
		if err != nil {
			return nil, api.Errorf(400, "%s", err.Error())
		}
		return machineAfter(host, list), nil
	}, api.Mutating())
	api.Handle("POST", "machines/:name/:action", func(r *api.Request) (any, error) {
		host, err := machineHost(r.Params["name"])
		if err != nil {
			return nil, err
		}
		act := machineActions[r.Params["action"]]
		if act == nil {
			return nil, api.Errorf(404, "No machine action %s", r.Params["action"])
		}
		list, err := act(host)
		if err != nil {
			return nil, err
		}
		return machineAfter(host, list), nil
	}, api.Mutating())
	api.Handle("GET", "machines/:name/login-command", func(r *api.Request) (any, error) {
		host, err := machineHost(r.Params["name"])
		if err != nil {
			return nil, err
		}
		return machineLoginCommand(host), nil
	})
	api.Handle("PATCH", "machines/:name", func(r *api.Request) (any, error) {
		host, err := machineHost(r.Params["name"])
		if err != nil {
			return nil, err
		}
		given := map[string]*bool{}
		for _, key := range []string{"enabled", "startAtBoot", "forwardAgent"} {
			v, set := r.Body[key]
			if !set || v == nil {
				continue
			}
			b, ok := v.(bool)
			if !ok {
				return nil, api.Errorf(400, "%s must be a boolean", key)
			}
			given[key] = &b
		}
		if len(given) == 0 {
			return nil, api.Errorf(400, "Nothing to set: give at least one option")
		}
		if v := given["enabled"]; v != nil {
			setEnabled(host, *v)
		}
		for _, option := range []string{"startAtBoot", "forwardAgent"} {
			if v := given[option]; v != nil {
				if _, err := setOption(host, option, *v); err != nil {
					return nil, err
				}
			}
		}
		return machineAfter(host, machineList()), nil
	}, api.Mutating())
	api.Handle("DELETE", "machines/:name", func(r *api.Request) (any, error) {
		name := r.Params["name"]
		host, err := machineHost(name)
		if err != nil {
			return nil, err
		}
		result := removeMachine(host, r.Query.Get("forget") == "1")
		if !result.Removed {
			return nil, api.Errorf(409, "Couldn't reach %s, so nothing on it was uninstalled. To forget it here anyway: ouijit machine remove %s --forget", name, name)
		}
		return map[string]any{"success": true, "removed": host, "uninstalled": result.Uninstalled}, nil
	}, api.Mutating())
}

// runForwarded answers a call another machine's ouid forwards: as the host,
// narrowed to what a sandbox may do where the caller was sandboxed there.
func runForwarded(args ipc.Args) (any, error) {
	var call forwardedCall
	if err := args.Bind(0, &call); err != nil {
		return nil, err
	}
	query := url.Values{}
	for _, pair := range call.Query {
		query.Add(pair[0], pair[1])
	}
	caller := api.Caller{Context: auth.Context{Scope: auth.Host}, Access: "all", Forwarded: true}
	if call.FromSandbox != nil {
		caller.Scope = auth.Scope(call.FromSandbox.Scope)
		caller.Sandboxed = true
	}
	if call.Body == nil {
		call.Body = map[string]any{}
	}
	done := make(chan forwardedAnswer, 1)
	go api.Run(&api.Request{Method: call.Method, Segments: call.Segments, Query: query, Body: call.Body, Caller: caller},
		func(status int, data any) {
			done <- forwardedAnswer{Status: status, Data: encode(data)}
		})
	return <-done, nil
}
