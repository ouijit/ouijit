// Package sandbox is where sessions run and what a sandboxed one may do: the
// placements and specs src/sandbox/types.ts defines, the settings kept against
// a project, and the Custom launcher's command line.
package sandbox

import (
	"crypto/sha1"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/ouijit/ouijit/ouid-go/internal/paths"
	"github.com/ouijit/ouijit/ouid-go/internal/store"
)

// Spec is a backend ("nono" or "custom") and the path its settings are kept against.
type Spec struct {
	Provider string `json:"provider"`
	Settings string `json:"settings"`
}

func (s *Spec) Map() map[string]any {
	if s == nil {
		return nil
	}
	return map[string]any{"provider": s.Provider, "settings": s.Settings}
}

// FromMap reads a spec as sessions carry it; anything else is the host.
func FromMap(m map[string]any) *Spec {
	provider, _ := m["provider"].(string)
	settings, _ := m["settings"].(string)
	if !IsBackend(provider) || settings == "" {
		return nil
	}
	return &Spec{Provider: provider, Settings: settings}
}

func Same(a, b *Spec) bool {
	if a == nil || b == nil {
		return a == nil && b == nil
	}
	return *a == *b
}

func IsBackend(id string) bool  { return id == "nono" || id == "custom" }
func IsProvider(id string) bool { return id == "none" || IsBackend(id) }

// Access levels as stored; the API calls them view, own-task and board.
const (
	Read = "read"
	Task = "task"
	All  = "all"
)

var accessWords = map[string]string{Read: "view", Task: "own-task", All: "board"}

func AccessWord(level string) string { return accessWords[level] }

// AccessFromWord is the stored level for an API word.
func AccessFromWord(word string) (string, bool) {
	for level, w := range accessWords {
		if w == word {
			return level, true
		}
	}
	return "", false
}

func DefaultKey(project string) string { return "defaultSandbox:" + project }
func AccessKey(settings string) string { return "sandboxCliAccess:" + settings }
func CustomKey(project string) string  { return "customSandbox:" + project }
func ProfileKey(project string) string { return "nonoProfile:" + project }
func HomeChatDir() string              { return filepath.Join(paths.UserData(), "chat") }
func SandboxableHook(hook string) bool {
	return hook == "start" || hook == "continue" || hook == "review" || hook == "done"
}
func isAccess(level string) bool { _, ok := accessWords[level]; return ok }
func setting(key string) string  { v, _ := store.GlobalSetting(key); return v }

// CliAccess is how much of the API sandboxes under these settings may use.
// Chat runs the board, so it starts at Whole board; a task's agent at View.
func CliAccess(settings string) string {
	if v := setting(AccessKey(settings)); isAccess(v) {
		return v
	}
	if settings == HomeChatDir() {
		return All
	}
	return Read
}

// Default is where a project runs things unless told otherwise: "none", "nono" or "custom".
func Default(project string) string {
	if v := setting(DefaultKey(project)); IsProvider(v) {
		return v
	}
	return "none"
}

// Resolve is where a session runs, as src/sandbox/resolve.ts decides it.
// placement is a provider id, a *Spec, or "" for the project's default.
func Resolve(project string, placement any, caller *Spec, hookType string) *Spec {
	if hookType != "" && !SandboxableHook(hookType) {
		return nil
	}
	if caller != nil {
		return caller
	}
	if spec, ok := placement.(*Spec); ok && spec != nil {
		return spec
	}
	provider, _ := placement.(string)
	if provider == "" {
		provider = setting(DefaultKey(project))
	}
	if IsBackend(provider) {
		return &Spec{Provider: provider, Settings: project}
	}
	return nil
}

// Launcher is a project's Custom launcher command, or "" where none is set.
func Launcher(project string) string {
	raw := setting(CustomKey(project))
	if raw == "" {
		return ""
	}
	var stored struct {
		Command any `json:"command"`
	}
	if json.Unmarshal([]byte(raw), &stored) != nil {
		return ""
	}
	command, _ := stored.Command.(string)
	return strings.TrimSpace(command)
}

// SetLauncher stores a launcher the spawn will accept, or clears it.
func SetLauncher(project, command string) error {
	command = strings.TrimSpace(command)
	stored := map[string]any{}
	if command != "" {
		if _, err := CommandTokens(command, nil); err != nil {
			return err
		}
		stored["command"] = command
	}
	raw, _ := json.Marshal(stored)
	return store.SetGlobalSetting(CustomKey(project), string(raw))
}

// Profile is the nono profile a project uses: one the user chose, or its own.
type Profile struct {
	Path string `json:"path"`
	Own  bool   `json:"own"`
}

func NonoProfile(project string) Profile {
	if chosen := setting(ProfileKey(project)); chosen != "" {
		return Profile{Path: chosen, Own: false}
	}
	return Profile{Path: ensureProjectProfile(project), Own: true}
}

func SetNonoProfile(project, file string) (Profile, error) {
	if err := store.SetGlobalSetting(ProfileKey(project), file); err != nil {
		return Profile{}, err
	}
	return NonoProfile(project), nil
}

var nonSlug = regexp.MustCompile(`[^a-z0-9]+`)

func projectProfileName(project string) string {
	slug := strings.Trim(nonSlug.ReplaceAllString(strings.ToLower(filepath.Base(project)), "-"), "-")
	sum := sha1.Sum([]byte(project))
	name := "ouijit-"
	if slug != "" {
		name += slug + "-"
	}
	return name + hex.EncodeToString(sum[:])[:6]
}

func nonoProfilesDir() string {
	base := os.Getenv("XDG_CONFIG_HOME")
	if base == "" || !filepath.IsAbs(base) {
		base = filepath.Join(paths.Home(), ".config")
	}
	return filepath.Join(base, "nono", "profiles")
}

func projectProfileStub(project string) (file string, stub []byte) {
	name := projectProfileName(project)
	stub, _ = json.MarshalIndent(struct {
		Meta    map[string]string `json:"meta"`
		Extends []string          `json:"extends"`
	}{map[string]string{"name": name}, []string{"ouijit"}}, "", "  ")
	return filepath.Join(nonoProfilesDir(), name+".json"), append(stub, '\n')
}

func ensureProjectProfile(project string) string {
	file, stub := projectProfileStub(project)
	_ = os.MkdirAll(filepath.Dir(file), 0o755)
	if f, err := os.OpenFile(file, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644); err == nil {
		_, _ = f.Write(stub)
		_ = f.Close()
	}
	return file
}

// RemoveUntouchedProfile removes the profile ensureProjectProfile wrote, unless the user has changed it since.
func RemoveUntouchedProfile(project string) {
	file, stub := projectProfileStub(project)
	if b, err := os.ReadFile(file); err == nil && string(b) == string(stub) {
		_ = os.Remove(file)
	}
}
