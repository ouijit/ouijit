package cliapi

import (
	"path/filepath"

	"github.com/ouijit/ouijit/ouid-go/internal/api"
	"github.com/ouijit/ouijit/ouid-go/internal/auth"
	"github.com/ouijit/ouijit/ouid-go/internal/cliapi/sandbox"
	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
	"github.com/ouijit/ouijit/ouid-go/internal/sessions"
)

func init() {
	api.Handle("POST", "sandbox/wrap", wrapRoute)
	api.Handle("POST", "sandbox/release", func(r *api.Request) (any, error) {
		token, ok := r.Body["token"].(string)
		if !ok {
			return nil, api.Errorf(400, "Missing token")
		}
		ReleaseCommand(r.Caller.PtyID, token)
		return map[string]any{"success": true}, nil
	})

	ipc.Handle("sandbox:nono-profile", func(args ipc.Args) (any, error) { return sandbox.NonoProfile(args.String(0)), nil })
	ipc.Handle("sandbox:set-nono-profile", func(args ipc.Args) (any, error) {
		var file *string
		_ = args.Bind(1, &file)
		if file == nil {
			return sandbox.SetNonoProfile(args.String(0), "")
		}
		return sandbox.SetNonoProfile(args.String(0), *file)
	})
	ipc.Handle("sandbox:reset-nono-profile", func(args ipc.Args) (any, error) { return sandbox.SetNonoProfile(args.String(0), "") })
}

func wrapRoute(r *api.Request) (any, error) {
	argv, ok := stringArgv(r.Body["argv"])
	if !ok {
		return nil, api.Errorf(400, "argv must be a non-empty array of strings")
	}
	cwd, _ := r.Body["cwd"].(string)
	if !filepath.IsAbs(cwd) {
		return nil, api.Errorf(400, "cwd must be an absolute path")
	}
	backend := "nono"
	if v, ok := r.Body["backend"]; ok && v != nil {
		b, _ := v.(string)
		if !sandbox.IsBackend(b) {
			return nil, api.Errorf(400, "Invalid backend: %v", v)
		}
		backend = b
	}
	wrapped, err := WrapCommand(r.Caller.PtyID, backend, argv, cwd)
	if err != nil {
		return nil, api.Errorf(409, "%s", err.Error())
	}
	return wrapped, nil
}

// WrapCommand wraps one command from a host terminal or chat in a sandbox,
// with the grants that terminal's task would get. Its token is sandbox-scoped;
// the caller must not pass it the terminal's own, which is the host's.
func WrapCommand(id, backend string, argv []string, cwd string) (map[string]any, error) {
	s, ok := sessions.Get(id)
	if !ok {
		return nil, errString("This terminal is not one Ouijit is running")
	}
	if !sandbox.IsBackend(backend) {
		return nil, errString("No sandbox called " + backend)
	}
	spec := sandbox.Resolve(s.ProjectPath, backend, nil, "")
	token := auth.IssueCommand(id, spec.Map())
	ctx := sandbox.Context{ProjectPath: s.ProjectPath, TaskID: s.TaskID, WorktreePath: s.WorktreePath, Settings: spec.Settings, Cwd: cwd, APIPort: api.Port()}
	launch, dir, err := sandbox.Wrap(*spec, sandbox.Launch{File: argv[0], Args: argv[1:], Env: map[string]string{"OUIJIT_API_TOKEN": token}}, ctx)
	if err != nil {
		auth.RevokeCommand(id, token)
		return nil, err
	}
	ipc.Push("terminal-sandbox", map[string]any{"ptyId": id, "sandboxProvider": backend})
	return map[string]any{"file": launch.File, "args": launch.Args, "env": launch.Env, "cwd": dir, "token": token}, nil
}

func ReleaseCommand(id, token string) {
	if !auth.RevokeCommand(id, token) {
		return
	}
	msg := map[string]any{"ptyId": id}
	if s, ok := sessions.Get(id); ok {
		if spec := sandbox.FromMap(s.Sandbox); spec != nil {
			msg["sandboxProvider"] = spec.Provider
		}
	}
	ipc.Push("terminal-sandbox", msg)
}

type errString string

func (e errString) Error() string { return string(e) }
