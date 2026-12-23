package projects

import (
	"crypto/sha1"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"unicode"

	"github.com/ouijit/ouijit/ouid-go/internal/api"
	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
	"github.com/ouijit/ouijit/ouid-go/internal/paths"
	"github.com/ouijit/ouijit/ouid-go/internal/store"
)

// The API names CLI access as Settings does; the stored levels are read, task and all.
var cliAccessWords = map[string]string{"read": "view", "task": "own-task", "all": "board"}

func homeChatDir() string { return filepath.Join(paths.UserData(), "chat") }

// CliAccess is the stored CLI access level of the sandbox settings at settings: read, task or all.
func CliAccess(settings string) string {
	v, _ := store.GlobalSetting("sandboxCliAccess:" + settings)
	if _, ok := cliAccessWords[v]; ok {
		return v
	}
	if settings == homeChatDir() {
		return "all"
	}
	return "read"
}

func parseCliAccess(v any) (string, error) {
	for level, word := range cliAccessWords {
		if v == word {
			return level, nil
		}
	}
	return "", api.Errorf(400, "Invalid cliAccess: %s. Must be one of: view, own-task, board", jsString(v))
}

const noLauncherMessage = "No sandbox command configured. Set one in Project Settings ▸ Sandbox ▸ Custom, or run `ouijit settings sandbox set --launcher <command>`."

// tokenizeCommand splits a launcher command into words as a POSIX shell
// would, without any expansion.
func tokenizeCommand(command string) ([]string, error) {
	var tokens []string
	var current strings.Builder
	inWord := false
	var quote rune
	rs := []rune(command)
	for i := 0; i < len(rs); i++ {
		ch := rs[i]
		switch {
		case quote == '\'':
			if ch == '\'' {
				quote = 0
			} else {
				current.WriteRune(ch)
			}
		case quote == '"':
			if ch == '"' {
				quote = 0
			} else if ch == '\\' && i+1 < len(rs) && strings.ContainsRune("\"\\$`\n", rs[i+1]) {
				i++
				current.WriteRune(rs[i])
			} else {
				current.WriteRune(ch)
			}
		case ch == '\'' || ch == '"':
			quote = ch
			inWord = true
		case ch == '\\':
			if i+1 >= len(rs) {
				return nil, errors.New("Sandbox command ends with a dangling backslash")
			}
			i++
			current.WriteRune(rs[i])
			inWord = true
		case unicode.IsSpace(ch):
			if inWord {
				tokens = append(tokens, current.String())
				current.Reset()
				inWord = false
			}
		default:
			current.WriteRune(ch)
			inWord = true
		}
	}
	if quote != 0 {
		kind := "double"
		if quote == '\'' {
			kind = "single"
		}
		return nil, fmt.Errorf("Sandbox command has an unterminated %s quote", kind)
	}
	if inWord {
		tokens = append(tokens, current.String())
	}
	return tokens, nil
}

func vetLauncher(command string) error {
	tokens, err := tokenizeCommand(command)
	if err != nil {
		return err
	}
	if len(tokens) == 0 || tokens[0] == "" {
		return errors.New(noLauncherMessage)
	}
	file := tokens[0]
	if strings.HasPrefix(file, "~/") {
		file = filepath.Join(paths.Home(), file[2:])
	}
	if strings.Contains(file, "/") && !filepath.IsAbs(file) {
		return fmt.Errorf(`Sandbox command "%s" is a relative path; it would resolve inside the task worktree, which the sandboxed agent can edit. Use an absolute path or a name on PATH.`, file)
	}
	return nil
}

func customSandboxKey(project string) string { return "customSandbox:" + project }

// Launcher is a project's Custom sandbox command, empty when it has none.
func Launcher(project string) string {
	command, _ := storedJSON(customSandboxKey(project))["command"].(string)
	return strings.TrimSpace(command)
}

// SetLauncher stores a launcher the spawn will accept, or none for an empty command.
func SetLauncher(project, command string) error {
	command = strings.TrimSpace(command)
	stored := map[string]any{}
	if command != "" {
		if err := vetLauncher(command); err != nil {
			return err
		}
		stored["command"] = command
	}
	return setJSON(customSandboxKey(project), stored)
}

func nonoProfilesDir() string {
	base := os.Getenv("XDG_CONFIG_HOME")
	if !filepath.IsAbs(base) {
		base = filepath.Join(paths.Home(), ".config")
	}
	return filepath.Join(base, "nono", "profiles")
}

var notSlug = regexp.MustCompile(`[^a-z0-9]+`)

func projectProfileName(project string) string {
	slug := strings.Trim(notSlug.ReplaceAllString(strings.ToLower(filepath.Base(project)), "-"), "-")
	sum := sha1.Sum([]byte(project))
	name := "ouijit-"
	if slug != "" {
		name += slug + "-"
	}
	return name + hex.EncodeToString(sum[:])[:6]
}

// ensureProjectProfile writes the project's own nono profile once, extending
// Ouijit's; from then on it is the user's file.
func ensureProjectProfile(project string) string {
	name := projectProfileName(project)
	file := filepath.Join(nonoProfilesDir(), name+".json")
	stub := fmt.Sprintf("{\n  \"meta\": {\n    \"name\": %q\n  },\n  \"extends\": [\n    \"ouijit\"\n  ]\n}\n", name)
	if err := os.MkdirAll(filepath.Dir(file), 0o755); err == nil {
		if f, err := os.OpenFile(file, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644); err == nil {
			_, _ = f.WriteString(stub)
			f.Close()
		}
	}
	return file
}

func nonoProfile(project string) map[string]any {
	if chosen, _ := store.GlobalSetting("nonoProfile:" + project); chosen != "" {
		return map[string]any{"path": chosen, "own": false}
	}
	return map[string]any{"path": ensureProjectProfile(project), "own": true}
}

func describeSandboxSettings(project string) map[string]any {
	place, _ := store.GlobalSetting("defaultSandbox:" + project)
	if !oneOf(place, sandboxProviderIDs) {
		place = "none"
	}
	var launcher any
	if l := Launcher(project); l != "" {
		launcher = l
	}
	return map[string]any{
		"default":   outwardSandbox(place),
		"profile":   nonoProfile(project),
		"cliAccess": cliAccessWords[CliAccess(project)],
		"launcher":  launcher,
	}
}

func putSandboxSettings(r *api.Request) (any, error) {
	if err := hostOnly(r); err != nil {
		return nil, err
	}
	project, err := projectOf(r)
	if err != nil {
		return nil, err
	}
	place, err := bodySandbox(r, "default", "default")
	if err != nil {
		return nil, err
	}
	access := ""
	if v, ok := r.Body["cliAccess"]; ok {
		if access, err = parseCliAccess(v); err != nil {
			return nil, err
		}
	}
	profile, hasProfile := r.Body["profile"]
	profilePath, isString := profile.(string)
	if hasProfile && profile != nil && !isString {
		return nil, api.Errorf(400, "profile must be a path, or null for the project's own")
	}
	launcher, hasLauncher := r.Body["launcher"]
	launcherCommand, launcherIsString := launcher.(string)
	if hasLauncher && !launcherIsString {
		return nil, api.Errorf(400, "launcher must be a string")
	}
	if profilePath != "" {
		if !filepath.IsAbs(profilePath) {
			return nil, api.Errorf(400, "profile must be an absolute path")
		}
		if info, err := os.Stat(profilePath); err != nil || !info.Mode().IsRegular() {
			return nil, api.Errorf(400, "No profile file at %s", profilePath)
		}
	}
	if hasLauncher {
		if err := SetLauncher(project, launcherCommand); err != nil {
			return nil, api.Errorf(400, "%s", err.Error())
		}
	}
	if place != "" {
		if err := store.SetGlobalSetting("defaultSandbox:"+project, place); err != nil {
			return nil, err
		}
	}
	if access != "" {
		if err := store.SetGlobalSetting("sandboxCliAccess:"+project, access); err != nil {
			return nil, err
		}
	}
	if hasProfile {
		if err := store.SetGlobalSetting("nonoProfile:"+project, profilePath); err != nil {
			return nil, err
		}
	}
	return describeSandboxSettings(project), nil
}

// bodySandbox reads a placement from the body, "" when it is not given.
func bodySandbox(r *api.Request, key, field string) (string, error) {
	v, ok := r.Body[key]
	if !ok {
		return "", nil
	}
	if v == "host" {
		return "none", nil
	}
	if oneOf(v, sandboxProviderIDs) {
		return v.(string), nil
	}
	return "", api.Errorf(400, "Invalid %s: %s. Must be one of: host, nono, custom", field, jsString(v))
}

func setNonoProfile(project, file string) (any, error) {
	if err := store.SetGlobalSetting("nonoProfile:"+project, file); err != nil {
		return nil, err
	}
	return nonoProfile(project), nil
}

func init() {
	ipc.Handle("sandbox:nono-profile", func(a ipc.Args) (any, error) { return nonoProfile(a.String(0)), nil })
	ipc.Handle("sandbox:set-nono-profile", func(a ipc.Args) (any, error) { return setNonoProfile(a.String(0), a.String(1)) })
	ipc.Handle("sandbox:reset-nono-profile", func(a ipc.Args) (any, error) { return setNonoProfile(a.String(0), "") })
	ipc.Handle("sandbox:custom-config", func(a ipc.Args) (any, error) {
		if l := Launcher(a.String(0)); l != "" {
			return map[string]any{"command": l}, nil
		}
		return map[string]any{}, nil
	})
	ipc.Handle("sandbox:set-custom-config", func(a ipc.Args) (any, error) {
		var config struct {
			Command string `json:"command"`
		}
		_ = a.Bind(1, &config)
		if err := SetLauncher(a.String(0), config.Command); err != nil {
			return map[string]any{"success": false, "error": err.Error()}, nil
		}
		return map[string]any{"success": true}, nil
	})
	api.Handle("GET", "sandbox-settings", func(r *api.Request) (any, error) {
		if err := hostOnly(r); err != nil {
			return nil, err
		}
		project, err := projectOf(r)
		if err != nil {
			return nil, err
		}
		return describeSandboxSettings(project), nil
	})
	api.Handle("PUT", "sandbox-settings", putSandboxSettings, api.Mutating())
}
