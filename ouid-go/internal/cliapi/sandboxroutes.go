package cliapi

import (
	"os"
	"path/filepath"

	"github.com/ouijit/ouijit/ouid-go/internal/api"
	"github.com/ouijit/ouijit/ouid-go/internal/auth"
	"github.com/ouijit/ouijit/ouid-go/internal/cliapi/sandbox"
	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
	"github.com/ouijit/ouijit/ouid-go/internal/sessions"
	"github.com/ouijit/ouijit/ouid-go/internal/store"
)

func init() {
	api.Handle("GET", "sandbox-settings", func(r *api.Request) (any, error) {
		if err := hostOnly(r); err != nil {
			return nil, err
		}
		project, err := r.Project()
		if err != nil {
			return nil, err
		}
		return describeSandboxSettings(project), nil
	})
	api.Handle("PUT", "sandbox-settings", putSandboxSettings, api.Mutating())
	api.Handle("POST", "sandbox/wrap", wrapRoute)
	api.Handle("POST", "sandbox/release", func(r *api.Request) (any, error) {
		token, ok := r.Body["token"].(string)
		if !ok {
			return nil, api.Errorf(400, "Missing token")
		}
		ReleaseCommand(r.Caller.PtyID, token)
		return map[string]any{"success": true}, nil
	})

	ipc.Handle("sandbox:status", func(args ipc.Args) (any, error) {
		project := args.String(0)
		launcher := sandbox.Launcher(project)
		custom := map[string]any{"providerId": "custom", "available": launcher != "", "detail": "Ready"}
		if launcher == "" {
			custom["detail"] = "Set a launcher first."
		}
		return []any{nonoStatus(), custom}, nil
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
	ipc.Handle("sandbox:custom-config", func(args ipc.Args) (any, error) {
		out := map[string]any{}
		if l := sandbox.Launcher(args.String(0)); l != "" {
			out["command"] = l
		}
		return out, nil
	})
	ipc.Handle("sandbox:set-custom-config", func(args ipc.Args) (any, error) {
		var config struct {
			Command string `json:"command"`
		}
		_ = args.Bind(1, &config)
		if err := sandbox.SetLauncher(args.String(0), config.Command); err != nil {
			return map[string]any{"success": false, "error": err.Error()}, nil
		}
		return map[string]any{"success": true}, nil
	})
}

func nonoStatus() map[string]any {
	return map[string]any{"providerId": "nono", "available": false, "detail": "nono is not installed"}
}

func describeSandboxSettings(project string) map[string]any {
	var launcher any
	if l := sandbox.Launcher(project); l != "" {
		launcher = l
	}
	return map[string]any{
		"default":   outwardSandbox(sandbox.Default(project)),
		"profile":   sandbox.NonoProfile(project),
		"cliAccess": sandbox.AccessWord(sandbox.CliAccess(project)),
		"launcher":  launcher,
	}
}

func putSandboxSettings(r *api.Request) (any, error) {
	if err := hostOnly(r); err != nil {
		return nil, err
	}
	project, err := r.Project()
	if err != nil {
		return nil, err
	}
	place, err := parseSandbox(r.Body["default"], "default")
	if err != nil {
		return nil, err
	}
	access := ""
	if v, ok := r.Body["cliAccess"]; ok && v != nil {
		word, _ := v.(string)
		level, ok := sandbox.AccessFromWord(word)
		if !ok {
			return nil, api.Errorf(400, "Invalid cliAccess: %v. Must be one of: view, own-task, board", v)
		}
		access = level
	}
	profile, hasProfile := r.Body["profile"]
	if hasProfile && profile != nil {
		if _, ok := profile.(string); !ok {
			return nil, api.Errorf(400, "profile must be a path, or null for the project's own")
		}
	}
	launcherValue, hasLauncher := r.Body["launcher"]
	launcher, isString := launcherValue.(string)
	if hasLauncher && !isString {
		return nil, api.Errorf(400, "launcher must be a string")
	}
	profilePath, _ := profile.(string)
	if profilePath != "" {
		if !filepath.IsAbs(profilePath) {
			return nil, api.Errorf(400, "profile must be an absolute path")
		}
		if st, err := os.Stat(profilePath); err != nil || !st.Mode().IsRegular() {
			return nil, api.Errorf(400, "No profile file at %s", profilePath)
		}
	}
	if hasLauncher {
		if err := sandbox.SetLauncher(project, launcher); err != nil {
			return nil, api.Errorf(400, "%s", err.Error())
		}
	}
	if place != "" {
		_ = store.SetGlobalSetting(sandbox.DefaultKey(project), place)
	}
	if access != "" {
		_ = store.SetGlobalSetting(sandbox.AccessKey(project), access)
	}
	if hasProfile {
		_, _ = sandbox.SetNonoProfile(project, profilePath)
	}
	return describeSandboxSettings(project), nil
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
