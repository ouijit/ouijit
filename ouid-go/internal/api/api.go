// Package api is the HTTP API the CLI and agent hooks call, on 127.0.0.1.
// Every request carries a session's bearer token; routes match by method and
// path segments after /api/, as src/api/router.ts does.
package api

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/auth"
	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
)

const defaultMaxBody = 65_536

// Caller is who makes a request: its token's session and scope, and the
// project's CLI access level where it is sandboxed.
type Caller struct {
	auth.Context
	Access    string
	Sandboxed bool
	Forwarded bool
}

type Request struct {
	Method   string
	Segments []string
	Params   map[string]string
	Query    url.Values
	Body     map[string]any
	Caller   Caller
}

func (r *Request) Path() string { return strings.Join(r.Segments, "/") }

// Project is ?project=, required.
func (r *Request) Project() (string, error) {
	p := r.Query.Get("project")
	if p == "" {
		return "", Errorf(400, "Missing ?project= query parameter")
	}
	return p, nil
}

func (r *Request) Int(param, label string) (int, error) {
	n, err := strconv.Atoi(strings.TrimSpace(r.Params[param]))
	if err != nil {
		return 0, Errorf(400, "%s must be an integer", label)
	}
	return n, nil
}

func (r *Request) Str(key string) (string, bool) {
	v, ok := r.Body[key].(string)
	return v, ok
}

// Error is a request that fails with an HTTP status and a message for the CLI to print.
type Error struct {
	Status  int
	Message string
}

func (e *Error) Error() string { return e.Message }

func Errorf(status int, format string, args ...any) error {
	return &Error{Status: status, Message: fmt.Sprintf(format, args...)}
}

// Rule is who in a sandbox may call a route; a route without one is the host's alone.
// Level is the CLI access it needs ("read" or "task"); Owns is what of the
// caller's own the request must name: terminal, task, project or chat.
type Rule struct {
	Level string
	Owns  string
}

var (
	Read         = &Rule{Level: "read"}
	OwnTerminal  = &Rule{Level: "read", Owns: "terminal"}
	OwnTask      = &Rule{Level: "task", Owns: "task"}
	InOwnProject = &Rule{Level: "read", Owns: "project"}
	ChatListens  = &Rule{Level: "read", Owns: "chat"}
)

type Handler func(r *Request) (any, error)

type Route struct {
	Method   string
	Pattern  []string
	Handler  Handler
	Mutating bool
	Sandbox  *Rule
	MaxBody  int
}

type Option func(*Route)

func Mutating() Option            { return func(r *Route) { r.Mutating = true } }
func Sandboxed(rule *Rule) Option { return func(r *Route) { r.Sandbox = rule } }
func MaxBody(bytes int) Option    { return func(r *Route) { r.MaxBody = bytes } }

var (
	mu     sync.RWMutex
	routes []*Route
)

// Handle adds a route; pattern segments starting with ':' are parameters.
func Handle(method, pattern string, h Handler, opts ...Option) {
	route := &Route{Method: method, Pattern: splitPath(pattern), Handler: h}
	for _, o := range opts {
		o(route)
	}
	mu.Lock()
	routes = append(routes, route)
	mu.Unlock()
}

func splitPath(p string) []string {
	var out []string
	for _, s := range strings.Split(p, "/") {
		if s != "" {
			out = append(out, s)
		}
	}
	return out
}

func match(method string, segments []string) (*Route, map[string]string) {
	mu.RLock()
	defer mu.RUnlock()
	for _, route := range routes {
		if route.Method != method || len(route.Pattern) != len(segments) {
			continue
		}
		params := map[string]string{}
		ok := true
		for i, p := range route.Pattern {
			if strings.HasPrefix(p, ":") {
				params[p[1:]] = segments[i]
			} else if p != segments[i] {
				ok = false
				break
			}
		}
		if ok {
			return route, params
		}
	}
	return nil, nil
}

// Hooks other packages set: how a caller's access is known, whether a sandbox
// may make a call, and what follows a call that succeeded.
var (
	WithAccess = func(c auth.Context) Caller {
		return Caller{Context: c, Access: "read", Sandboxed: c.Scope == auth.Sandbox}
	}
	SandboxAllows = func(r *Request, rule *Rule) bool { return false }
	// Elsewhere answers a call another machine should, with that machine's
	// status and body; handled false keeps it here. Machines sets it.
	Elsewhere = func(r *Request, route *Route) (status int, body json.RawMessage, handled bool) { return 0, nil, false }
	// Widen adds to a result before it is replied: other machines' rows of a listing.
	Widen   = func(r *Request, result any) any { return result }
	afterMu sync.RWMutex
	after   []func(r *Request, route *Route, result any)
	before  []func(r *Request, route *Route) func(result any)
)

// After runs once a call has replied 200, in the order added.
func After(f func(r *Request, route *Route, result any)) {
	afterMu.Lock()
	after = append(after, f)
	afterMu.Unlock()
}

// Before runs before a handler; what it returns runs after a 200 reply, with the result.
func Before(f func(r *Request, route *Route) func(result any)) {
	afterMu.Lock()
	before = append(before, f)
	afterMu.Unlock()
}

var ready = make(chan struct{})
var readyOnce sync.Once

// Ready releases requests held until ouid has started.
func Ready() { readyOnce.Do(func() { close(ready) }) }

func writeJSON(w http.ResponseWriter, status int, data any) {
	body, err := json.Marshal(data)
	if err != nil {
		status, body = 500, []byte(`{"error":"Internal server error"}`)
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_, _ = w.Write(body)
}

// Run is one call by a caller already known; reply is called once.
func Run(r *Request, reply func(status int, data any)) {
	route, params := match(r.Method, r.Segments)
	if route == nil {
		reply(404, map[string]any{"error": fmt.Sprintf("No route for %s /api/%s", r.Method, r.Path())})
		return
	}
	r.Params = params
	if !r.Caller.Forwarded && r.Caller.Scope != auth.Host && !SandboxAllows(r, route.Sandbox) {
		reply(403, map[string]any{"error": "Forbidden"})
		return
	}
	afterMu.RLock()
	befores := append([]func(*Request, *Route) func(any){}, before...)
	afters := append([]func(*Request, *Route, any){}, after...)
	afterMu.RUnlock()
	var thens []func(any)
	for _, b := range befores {
		if then := b(r, route); then != nil {
			thens = append(thens, then)
		}
	}
	if status, body, handled := Elsewhere(r, route); handled {
		reply(status, body)
		if status == 200 {
			var answered struct {
				Data any `json:"data"`
			}
			_ = json.Unmarshal(body, &answered)
			for _, then := range thens {
				then(answered.Data)
			}
		}
		return
	}
	result, err := route.Handler(r)
	if err == nil {
		result = Widen(r, result)
	}
	if err != nil {
		var apiErr *Error
		if errors.As(err, &apiErr) {
			reply(apiErr.Status, map[string]any{"error": apiErr.Message})
		} else {
			reply(500, map[string]any{"error": err.Error()})
		}
		return
	}
	reply(200, map[string]any{"data": result})
	if route.Mutating {
		resource := ""
		if len(r.Segments) > 0 {
			resource = r.Segments[0]
		}
		ipc.Push("cli-change", map[string]any{
			"project":  r.Query.Get("project"),
			"action":   fmt.Sprintf("%s /api/%s", r.Method, r.Path()),
			"resource": resource,
			"ts":       time.Now().UnixMilli(),
		})
	}
	for _, then := range thens {
		then(result)
	}
	for _, a := range afters {
		a(r, route, result)
	}
}

func serveAPI(w http.ResponseWriter, req *http.Request) {
	<-ready
	segments := splitPath(strings.TrimPrefix(req.URL.EscapedPath(), "/api/"))
	ctx, ok := auth.FromHeader(req.Header.Get("Authorization"))
	if !ok {
		writeJSON(w, 401, map[string]any{"error": "Unauthorized"})
		return
	}
	route, _ := match(req.Method, segments)
	if route == nil {
		writeJSON(w, 404, map[string]any{"error": fmt.Sprintf("No route for %s /api/%s", req.Method, strings.Join(segments, "/"))})
		return
	}
	caller := WithAccess(ctx)
	body := map[string]any{}
	mayCall := caller.Scope == auth.Host || route.Sandbox != nil
	if mayCall && req.Method != "GET" && req.Method != "DELETE" {
		limit := route.MaxBody
		if limit == 0 {
			limit = defaultMaxBody
		}
		raw, err := io.ReadAll(io.LimitReader(req.Body, int64(limit)+1))
		if err != nil || len(raw) > limit {
			writeJSON(w, 400, map[string]any{"error": "Invalid JSON body"})
			return
		}
		if len(strings.TrimSpace(string(raw))) > 0 {
			if err := json.Unmarshal(raw, &body); err != nil {
				writeJSON(w, 400, map[string]any{"error": "Invalid JSON body"})
				return
			}
		}
	}
	done := make(chan struct{})
	go Run(&Request{Method: req.Method, Segments: segments, Query: req.URL.Query(), Body: body, Caller: caller},
		func(status int, data any) {
			writeJSON(w, status, data)
			close(done)
		})
	<-done
}

// HookStatus is set by whoever tracks agent status: the hook endpoint's "status" action.
var HookStatus = func(ptyID, status string) {}

func serveHook(w http.ResponseWriter, req *http.Request) {
	if req.Method != http.MethodPost {
		w.WriteHeader(404)
		return
	}
	ctx, ok := auth.FromHeader(req.Header.Get("Authorization"))
	if !ok {
		w.WriteHeader(401)
		return
	}
	raw, err := io.ReadAll(io.LimitReader(req.Body, 4097))
	if err != nil || len(raw) > 4096 {
		w.WriteHeader(400)
		return
	}
	var body map[string]any
	if json.Unmarshal(raw, &body) != nil {
		w.WriteHeader(400)
		return
	}
	action, _ := body["action"].(string)
	if action != "status" {
		w.WriteHeader(200)
		return
	}
	ptyID, ok := body["ptyId"].(string)
	if !ok {
		w.WriteHeader(400)
		return
	}
	if ptyID != ctx.PtyID {
		w.WriteHeader(403)
		return
	}
	status, _ := body["status"].(string)
	if status == "thinking" || status == "ready" {
		HookStatus(ptyID, status)
	}
	w.WriteHeader(200)
}

var port int

func Port() int { return port }

// Listen serves on 127.0.0.1:preferred, or any port when that one is taken.
func Listen(preferred int) error {
	var ln net.Listener
	var err error
	if preferred > 0 {
		ln, err = net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", preferred))
	}
	if ln == nil {
		ln, err = net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			return err
		}
	}
	port = ln.Addr().(*net.TCPAddr).Port
	mux := http.NewServeMux()
	mux.HandleFunc("/api/", serveAPI)
	mux.HandleFunc("/hook", serveHook)
	mux.HandleFunc("/", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(404) })
	go func() { _ = http.Serve(ln, mux) }()
	return nil
}
