package terminals

import (
	"encoding/json"

	"github.com/ouijit/ouijit/ouid-go/internal/api"
	"github.com/ouijit/ouijit/ouid-go/internal/cliapi/sandbox"
	"github.com/ouijit/ouijit/ouid-go/internal/store"
)

// ResolveSandbox is where a session runs, from what a spawn asked for: a spec
// already resolved, a backend for the session's own project, or absent for
// the project's default. Nil is the host.
func ResolveSandbox(projectPath string, placement json.RawMessage) *Sandbox {
	var spec Sandbox
	if json.Unmarshal(placement, &spec) == nil && sandbox.IsBackend(spec.Provider) && spec.Settings != "" {
		return &spec
	}
	var provider string
	if json.Unmarshal(placement, &provider) != nil || provider == "" {
		provider, _ = store.GlobalSetting("defaultSandbox:" + projectPath)
	}
	if sandbox.IsBackend(provider) {
		return &Sandbox{Provider: provider, Settings: projectPath}
	}
	return nil
}

// A sandboxLaunchError is a backend refusing to start a session.
type sandboxLaunchError struct {
	provider string
	message  string
}

func (e *sandboxLaunchError) Error() string { return e.message }

type sandboxTarget struct {
	projectPath  string
	cwd          string
	taskID       *int
	worktreePath string
}

// sandboxLaunch runs a host launch through the sandbox's backend. env must
// already be complete: a backend adds hints, never the OUIJIT_* contract.
func sandboxLaunch(l launch, env map[string]string, spec *Sandbox, target sandboxTarget) (launch, map[string]string, string, error) {
	if spec == nil {
		return l, env, target.cwd, nil
	}
	ctx := sandbox.Context{
		ProjectPath:  target.projectPath,
		TaskID:       target.taskID,
		WorktreePath: target.worktreePath,
		Settings:     spec.Settings,
		Cwd:          target.cwd,
		APIPort:      api.Port(),
	}
	wrapped, cwd, err := sandbox.Wrap(sandbox.Spec(*spec), sandbox.Launch{File: l.file, Args: l.args, Env: env}, ctx)
	if err != nil {
		return l, nil, "", &sandboxLaunchError{spec.Provider, err.Error()}
	}
	return launch{file: wrapped.File, args: wrapped.Args, env: l.env}, wrapped.Env, cwd, nil
}
