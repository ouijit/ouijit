package terminals

import (
	"os"
	"path/filepath"
	"strings"

	"github.com/ouijit/ouijit/ouid-go/internal/paths"
)

func shellIntegrationDir() string { return filepath.Join(paths.OuijitDir(), "shell-integration") }

func installShellIntegration() {
	dir := shellIntegrationDir()
	files := map[string]string{
		filepath.Join(dir, "zsh", ".zshenv"):               zshEnv,
		filepath.Join(dir, "zsh", ".zshrc"):                zshRc,
		filepath.Join(dir, "ouijit-zsh-integration.zsh"):   zshIntegration,
		filepath.Join(dir, "ouijit-bash-integration.bash"): bashIntegration,
		filepath.Join(dir, "ouijit-fish-integration.fish"): fishIntegration,
	}
	for file, content := range files {
		_ = os.MkdirAll(filepath.Dir(file), 0o755)
		if err := os.WriteFile(file, []byte(content), 0o644); err != nil {
			log.Warn("shell integration not installed", "file", file, "error", err.Error())
		}
	}
}

type launch struct {
	file string
	args []string
	env  map[string]string
}

func shellIs(shell, name string) bool { return shell == name || strings.HasSuffix(shell, "/"+name) }

// integrated is whether a shell keeps the wrapper dir first in PATH and reports OSC 133 exit codes.
func integrated(shell string) bool {
	return shellIs(shell, "zsh") || shellIs(shell, "bash") || shellIs(shell, "fish")
}

// shellLaunch is how a shell starts with Ouijit's integration and, once at
// its first prompt, command.
func shellLaunch(shell, command, zdotdir string) launch {
	dir := shellIntegrationDir()
	env := map[string]string{}
	if command != "" {
		env["OUIJIT_STARTUP_COMMAND"] = command
	}
	switch {
	case shellIs(shell, "zsh"):
		env["OUIJIT_ZSH_ZDOTDIR"] = zdotdir
		env["ZDOTDIR"] = filepath.Join(dir, "zsh")
		if command != "" {
			env["POWERLEVEL9K_INSTANT_PROMPT"] = "off"
		}
		return launch{file: shell, env: env}
	case shellIs(shell, "bash"):
		return launch{file: shell, args: []string{"--init-file", filepath.Join(dir, "ouijit-bash-integration.bash")}, env: env}
	case shellIs(shell, "fish"):
		return launch{file: shell, args: []string{"-C", "source '" + filepath.Join(dir, "ouijit-fish-integration.fish") + "'"}, env: env}
	}
	if command == "" {
		return launch{file: shell}
	}
	return launch{file: "/bin/sh", args: []string{"-c", `export PATH="$OUIJIT_WRAPPER_DIR:$PATH"; (` + command + `); exec ` + shell}}
}
