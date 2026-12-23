package terminals

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"

	"github.com/ouijit/ouijit/ouid-go/internal/api"
	"github.com/ouijit/ouijit/ouid-go/internal/core"
	"github.com/ouijit/ouijit/ouid-go/internal/paths"
	"github.com/ouijit/ouijit/ouid-go/internal/store"
)

// hostEnv is the user's environment for a process to start from; a sandboxed
// one starts from what ouid was launched with, plus the user's PATH.
func hostEnv(sandbox *Sandbox) map[string]string {
	env := map[string]string{}
	if sandbox != nil {
		for k, v := range core.LaunchEnv {
			env[k] = v
		}
		env["PATH"] = os.Getenv("PATH")
		return env
	}
	for _, kv := range os.Environ() {
		if i := strings.IndexByte(kv, '='); i > 0 {
			env[kv[:i]] = kv[i+1:]
		}
	}
	return env
}

// SessionEnv is the OUIJIT_* contract every session process gets, terminal
// or chat agent: its id and API token, and the wrapper dir first on PATH.
func SessionEnv(sessionID, token string, base map[string]string) map[string]string {
	wrappers := paths.WrapperBinDir()
	env := map[string]string{
		"OUIJIT_SESSION_ID":            sessionID,
		"OUIJIT_API_URL":               fmt.Sprintf("http://127.0.0.1:%d", api.Port()),
		"OUIJIT_API_TOKEN":             token,
		"OUIJIT_WRAPPER_DIR":           wrappers,
		"OUIJIT_SHELL_INTEGRATION_DIR": shellIntegrationDir(),
		"PATH":                         wrappers + ":" + base["PATH"],
		"OUIJIT_USER_DATA":             paths.UserData(),
	}
	agent := filepath.Join(paths.OuidDir(), "agent.sock")
	if _, err := os.Readlink(agent); err == nil {
		env["SSH_AUTH_SOCK"] = agent
	}
	return env
}

func homeChatDir() string { return filepath.Join(paths.UserData(), "chat") }

// sandboxReferenceEnv points a sandboxed session at the CLI reference for its
// backend and CLI access, so an agent is not told of commands it will be refused.
func sandboxReferenceEnv(sandbox *Sandbox) map[string]string {
	if sandbox == nil {
		return nil
	}
	access, _ := store.GlobalSetting("sandboxCliAccess:" + sandbox.Settings)
	if access != "read" && access != "task" && access != "all" {
		access = "read"
		if sandbox.Settings == homeChatDir() {
			access = "all"
		}
	}
	name := fmt.Sprintf("ouijit-cli-reference-%s-%s.md", sandbox.Provider, access)
	return map[string]string{"OUIJIT_SANDBOX_REFERENCE_FILE": filepath.Join(paths.OuijitDir(), name)}
}

var (
	localesMu sync.Mutex
	locales   []string
	utf8Name  = regexp.MustCompile(`(?i)\.utf-?8$`)
)

// terminalLocale is a LANG for a terminal whose environment names none:
// xterm.js decodes UTF-8 alone, and under C every byte above 0x7f is unprintable.
func terminalLocale(env map[string]string) map[string]string {
	if env["LC_ALL"] != "" || env["LC_CTYPE"] != "" || env["LANG"] != "" {
		return nil
	}
	var utf8 []string
	for _, name := range installedLocales() {
		if name = strings.TrimSpace(name); utf8Name.MatchString(name) {
			utf8 = append(utf8, name)
		}
	}
	for _, prefix := range []string{"en_US.", "C."} {
		for _, name := range utf8 {
			if strings.HasPrefix(name, prefix) {
				return map[string]string{"LANG": name}
			}
		}
	}
	if len(utf8) > 0 {
		return map[string]string{"LANG": utf8[0]}
	}
	return nil
}

func installedLocales() []string {
	localesMu.Lock()
	defer localesMu.Unlock()
	if len(locales) == 0 {
		out, err := exec.Command("locale", "-a").Output()
		if err == nil {
			locales = strings.Split(string(out), "\n")
		}
	}
	return locales
}

func environ(env map[string]string) []string {
	out := make([]string, 0, len(env))
	for k, v := range env {
		out = append(out, k+"="+v)
	}
	sort.Strings(out)
	return out
}

func merge(into map[string]string, from map[string]string) {
	for k, v := range from {
		into[k] = v
	}
}
