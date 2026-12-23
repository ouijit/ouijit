package cliapi

import (
	"net/url"
	"os"
	"path/filepath"
	"strings"

	"github.com/ouijit/ouijit/ouid-go/internal/api"
	"github.com/ouijit/ouijit/ouid-go/internal/cliapi/sandbox"
	"github.com/ouijit/ouijit/ouid-go/internal/sessions"
	"github.com/ouijit/ouijit/ouid-go/internal/window"
)

const shellLabel = "Shell"

// A sandbox may list its own terminal's panels and read them, and attach
// markdown from its worktree. Browser tabs and runners stay the host's: one
// loads any URL in this window, the other runs a script on the host.
func init() {
	api.Handle("POST", "terminals/:ptyId/diff", func(r *api.Request) (any, error) {
		return terminalPanelsOp(r.Params["ptyId"], "diff-open", "")
	}, api.Mutating(), api.Sandboxed(api.OwnTerminal))
	api.Handle("DELETE", "terminals/:ptyId/diff", func(r *api.Request) (any, error) {
		return terminalPanelsOp(r.Params["ptyId"], "diff-close", "")
	}, api.Mutating(), api.Sandboxed(api.OwnTerminal))

	api.Handle("GET", "panels/:ptyId", func(r *api.Request) (any, error) {
		return terminalPanelsOp(r.Params["ptyId"], "list-all", "")
	}, api.Sandboxed(api.OwnTerminal))
	api.Handle("POST", "panels/:ptyId/focus", panelByID("focus"), api.Mutating(), api.Sandboxed(api.OwnTerminal))
	api.Handle("POST", "panels/:ptyId/hide", func(r *api.Request) (any, error) {
		return terminalPanelsOp(r.Params["ptyId"], "hide", "")
	}, api.Mutating(), api.Sandboxed(api.OwnTerminal))
	api.Handle("POST", "panels/:ptyId/close", panelByID("close"), api.Mutating(), api.Sandboxed(api.OwnTerminal))
	api.Handle("GET", "panels/:ptyId/:id/screen", readPanel, api.Sandboxed(api.OwnTerminal))
	api.Handle("POST", "panels/:ptyId/:kind", addPanel, api.Mutating(), api.Sandboxed(api.OwnTerminal))
}

func panelByID(action string) api.Handler {
	return func(r *api.Request) (any, error) {
		id, _ := r.Body["id"].(string)
		if id == "" {
			return nil, api.Errorf(400, "Missing id")
		}
		return terminalPanelsOp(r.Params["ptyId"], action, id)
	}
}

func panelRequest(op map[string]any, fallback string) (window.Response, error) {
	result := window.Panel(op)
	if !result.OK() {
		msg := result.Error()
		if msg == "" {
			msg = fallback
		}
		return nil, api.Errorf(404, "%s", msg)
	}
	return result, nil
}

func requireLive(id string) error {
	if !sessions.IsLive(id) {
		return api.Errorf(404, "PTY %s not found or inactive", id)
	}
	return nil
}

func orEmpty(v any) any {
	if v == nil {
		return []any{}
	}
	return v
}

func terminalPanelsOp(id, action, value string) (any, error) {
	if err := requireLive(id); err != nil {
		return nil, err
	}
	op := map[string]any{"ptyId": id, "action": action}
	if value != "" {
		op["value"] = value
	}
	result, err := panelRequest(op, "Panel operation failed")
	if err != nil {
		return nil, err
	}
	diffOpen, _ := result["diffOpen"].(bool)
	return map[string]any{"sessionId": id, "panels": orEmpty(result["panels"]), "diffOpen": diffOpen}, nil
}

// runPanelOp adds a panel; sandbox is a spec, "none" for the host, or nil for the window's default.
func runPanelOp(id, kind, value string, place any, shell bool) (any, error) {
	if err := requireLive(id); err != nil {
		return nil, err
	}
	op := map[string]any{"ptyId": id, "action": "add", "kind": kind}
	if value != "" {
		op["value"] = value
	}
	switch p := place.(type) {
	case *sandbox.Spec:
		if p != nil {
			op["sandbox"] = p.Map()
		}
	case string:
		if p != "" {
			op["sandbox"] = p
		}
	}
	if shell {
		op["shell"] = true
	}
	result, err := panelRequest(op, "Panel operation failed")
	if err != nil {
		return nil, err
	}
	return map[string]any{"sessionId": id, "kind": kind, "panels": orEmpty(result["panels"])}, nil
}

func readPanel(r *api.Request) (any, error) {
	id, panel := r.Params["ptyId"], r.Params["id"]
	lines, err := readLines(r)
	if err != nil {
		return nil, err
	}
	op := map[string]any{"ptyId": id, "action": "read", "value": panel}
	if lines != nil {
		op["lines"] = lines
	}
	if r.Caller.Sandboxed {
		if own := callerSandbox(r.Caller); own != nil {
			op["readerSandbox"] = own.Map()
		} else {
			op["readerSandbox"] = nil
		}
		op["readerPtyId"] = r.Caller.PtyID
	}
	result, err := panelRequest(op, "Panel read failed")
	if err != nil {
		return nil, err
	}
	out := map[string]any{"sessionId": id, "id": panel}
	if read, ok := result["read"].(map[string]any); ok {
		for k, v := range read {
			out[k] = v
		}
	}
	return out, nil
}

func parsePanelKind(segment string) (string, error) {
	switch segment {
	case "markdown", "browser", "runner", "overview":
		return segment, nil
	}
	return "", api.Errorf(404, "Unknown panel kind '%s' (expected 'markdown', 'browser', 'runner' or 'overview')", segment)
}

func panelValue(kind string, body map[string]any) (string, error) {
	switch kind {
	case "runner":
		s, _ := body["script"].(string)
		if s == "" {
			return "", api.Errorf(400, "Missing script")
		}
		return s, nil
	case "markdown":
		p, _ := body["path"].(string)
		if p == "" {
			return "", api.Errorf(400, "Missing path")
		}
		if !strings.HasSuffix(p, ".md") {
			return "", api.Errorf(400, "Markdown path must be a .md file")
		}
		if !filepath.IsAbs(p) {
			wd, _ := os.Getwd()
			p = filepath.Join(wd, p)
		}
		return filepath.Clean(p), nil
	}
	raw, _ := body["url"].(string)
	if raw == "" {
		return "", api.Errorf(400, "Missing url")
	}
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Scheme == "" {
		return "", api.Errorf(400, "Invalid url: %s", raw)
	}
	if parsed.Scheme != "http" && parsed.Scheme != "https" {
		return "", api.Errorf(400, "A browser url must be http(s)")
	}
	return raw, nil
}

func addPanel(r *api.Request) (any, error) {
	id := r.Params["ptyId"]
	kind, err := parsePanelKind(r.Params["kind"])
	if err != nil {
		return nil, err
	}
	if kind == "runner" && r.Body["shell"] == true {
		return addShell(r, id)
	}
	if kind == "overview" {
		return runPanelOp(id, kind, "", nil, false)
	}
	value, err := panelValue(kind, r.Body)
	if err != nil {
		return nil, err
	}
	if r.Caller.Sandboxed {
		return addSandboxedPanel(r, id, kind, value)
	}
	var place any
	if kind == "runner" {
		if place, err = hostRunnerSandbox(r, id); err != nil {
			return nil, err
		}
	}
	return runPanelOp(id, kind, value, place, false)
}

// hostRunnerSandbox is where a host caller's runner runs: as asked, or nil for the window's project default.
func hostRunnerSandbox(r *api.Request, id string) (any, error) {
	asked, err := parseSandbox(r.Body["sandbox"], "sandbox")
	if err != nil || asked == "" {
		return nil, err
	}
	s, _ := sessions.Get(id)
	if s.ProjectPath == "" {
		return nil, nil
	}
	if spec := sandbox.Resolve(s.ProjectPath, asked, nil, ""); spec != nil {
		return spec, nil
	}
	return "none", nil
}

func worktreeRelative(id, file string) string {
	s, ok := sessions.Get(id)
	if !ok || !filepath.IsAbs(file) {
		return ""
	}
	rel, _ := relativeWithin(root(s), file)
	return rel
}

var loopbackHosts = map[string]bool{"localhost": true, "127.0.0.1": true, "[::1]": true}

// What a sandboxed caller adds runs in its own sandbox. A runner on the host,
// or a page other than its own machine's, waits for the user as an ask does.
func addSandboxedPanel(r *api.Request, id, kind, value string) (any, error) {
	switch kind {
	case "markdown":
		if worktreeRelative(r.Caller.PtyID, value) == "" {
			return nil, api.Errorf(403, "A sandboxed terminal attaches markdown from its own worktree")
		}
		return runPanelOp(id, kind, value, nil, false)
	case "browser":
		parsed, _ := url.Parse(value)
		host := parsed.Hostname()
		if strings.Contains(host, ":") {
			host = "[" + host + "]"
		}
		if loopbackHosts[host] {
			return runPanelOp(id, kind, value, nil, false)
		}
		s, err := callerContext(r)
		if err != nil {
			return nil, err
		}
		holdOpen(r.Caller.PtyID, id, value, root(s), askMessage(r))
		return map[string]any{"sessionId": id, "kind": kind, "status": "pending"}, nil
	}
	place, outside, err := elsewhere(r)
	if err != nil {
		return nil, err
	}
	if outside {
		ask, err := askRun(r)
		if err != nil {
			return nil, err
		}
		ask.Sandbox = place
		return askUser(r, ask), nil
	}
	return runPanelOp(id, kind, value, callerSandbox(r.Caller), false)
}

// elsewhere is where a sandboxed caller asked for something to run when that
// is outside its own sandbox: the host (nil), or another sandbox, which the user approves.
func elsewhere(r *api.Request) (*sandbox.Spec, bool, error) {
	asked, err := parseSandbox(r.Body["sandbox"], "sandbox")
	if err != nil {
		return nil, false, err
	}
	own := callerSandbox(r.Caller)
	if own != nil && (asked == "" || asked == own.Provider) {
		return nil, false, nil
	}
	if asked == "" || asked == "none" {
		return nil, true, nil
	}
	s, err := callerContext(r)
	if err != nil {
		return nil, false, err
	}
	return sandbox.Resolve(s.ProjectPath, asked, nil, ""), true, nil
}

// addShell: a sandboxed caller's shell opens in its own sandbox; anywhere else, once the user approves.
func addShell(r *api.Request, id string) (any, error) {
	if !r.Caller.Sandboxed {
		place, err := hostRunnerSandbox(r, id)
		if err != nil {
			return nil, err
		}
		return runPanelOp(id, "runner", shellLabel, place, true)
	}
	place, outside, err := elsewhere(r)
	if err != nil {
		return nil, err
	}
	if outside {
		s, err := callerContext(r)
		if err != nil {
			return nil, err
		}
		shell := os.Getenv("SHELL")
		if shell == "" {
			shell = "/bin/sh"
		}
		return askUser(r, AskRun{Command: shell, Cwd: root(s), Shell: true, Sandbox: place}), nil
	}
	return runPanelOp(id, "runner", shellLabel, callerSandbox(r.Caller), true)
}
