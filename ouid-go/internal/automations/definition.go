// Package automations runs standing instructions, a command or both, whenever
// one of their triggers fires: a schedule, an Ouijit event, or a call to their
// endpoint. Each lives in a folder of its own under paths.Automations().
package automations

import (
	"encoding/json"
	"errors"
	"io/fs"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"unicode"

	"golang.org/x/text/unicode/norm"

	"github.com/ouijit/ouijit/ouid-go/internal/paths"
)

const (
	defaultCap       = 30
	defaultTimeLimit = 15
	definitionFile   = "automation.md"
	notesFile        = "notes.md"
)

var (
	agentIDs    = []string{"claude", "codex", "pi", "opencode", "acp"}
	eventKinds  = []string{"task-moved", "turn-ended", "asked", "hook-failed", "pr-changed"}
	prChanges   = []string{"review-requested", "reviewed", "commented", "checks", "merged"}
	columns     = []string{"todo", "in_progress", "in_review", "done"}
	hooks       = []string{"start", "continue", "review", "done"}
	sandboxIDs  = []string{"none", "nono", "custom"}
	validID     = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,59}$`)
	frontmatter = regexp.MustCompile(`^---\n([\s\S]*?)\n---\n?([\s\S]*)$`)
)

func oneOf(list []string, s string) bool {
	for _, v := range list {
		if v == s {
			return true
		}
	}
	return false
}

// Trigger is one of a schedule (every, at with days, or cron), an event
// filter (on, with project, to, hook, change, mine), or an endpoint (url,
// keepRunning), as automation.md stores it.
type Trigger struct {
	Kind        string          `json:"kind"`
	Every       *float64        `json:"every,omitempty"`
	At          *string         `json:"at,omitempty"`
	Days        json.RawMessage `json:"days,omitempty"`
	Cron        *string         `json:"cron,omitempty"`
	On          string          `json:"on,omitempty"`
	Project     string          `json:"project,omitempty"`
	To          string          `json:"to,omitempty"`
	Hook        string          `json:"hook,omitempty"`
	Change      string          `json:"change,omitempty"`
	Mine        bool            `json:"mine,omitempty"`
	URL         string          `json:"url,omitempty"`
	KeepRunning string          `json:"keepRunning,omitempty"`
}

func (t Trigger) isSchedule() bool { return t.Kind == "schedule" }

// days is "daily", "weekdays", or weekday numbers with Sunday 0.
func (t Trigger) days() (string, []int) {
	var word string
	if json.Unmarshal(t.Days, &word) == nil {
		return word, nil
	}
	var list []int
	_ = json.Unmarshal(t.Days, &list)
	return "", list
}

type Definition struct {
	ID           string
	Name         string
	Project      *string
	StartIn      string
	Triggers     []Trigger
	Agent        string
	Sandbox      string
	State        string
	Cap          int
	TimeLimit    int
	Command      string
	Instructions string
}

func (d *Definition) projectPath() string {
	if d.Project == nil {
		return ""
	}
	return *d.Project
}

func (d *Definition) endpoint() *Trigger {
	for i := range d.Triggers {
		if d.Triggers[i].Kind == "endpoint" {
			return &d.Triggers[i]
		}
	}
	return nil
}

func slugify(name string) string {
	var b strings.Builder
	for _, r := range norm.NFKD.String(name) {
		if unicode.Is(unicode.Mn, r) {
			continue
		}
		b.WriteRune(unicode.ToLower(r))
	}
	slug := strings.Trim(regexp.MustCompile(`[^a-z0-9]+`).ReplaceAllString(b.String(), "-"), "-")
	if len(slug) > 60 {
		slug = slug[:60]
	}
	slug = strings.TrimRight(slug, "-")
	if slug == "" {
		return "automation"
	}
	return slug
}

func automationDir(id string) string { return filepath.Join(paths.Automations(), id) }

func notesPath(id string) string { return filepath.Join(automationDir(id), notesFile) }

// formatDefinition writes each frontmatter value as JSON, which YAML reads
// too, so a person can edit the file and Ouijit needs no YAML parser.
func formatDefinition(d *Definition) string {
	var lines []string
	add := func(key string, value any) {
		b, _ := json.Marshal(value)
		lines = append(lines, key+": "+string(b))
	}
	add("name", d.Name)
	add("project", d.Project)
	if d.StartIn != "" {
		add("start-in", d.StartIn)
	}
	triggers := d.Triggers
	if triggers == nil {
		triggers = []Trigger{}
	}
	add("triggers", triggers)
	add("agent", d.Agent)
	add("sandbox", d.Sandbox)
	add("state", d.State)
	add("cap", d.Cap)
	add("time-limit", d.TimeLimit)
	if d.Command != "" {
		add("run", d.Command)
	}
	return "---\n" + strings.Join(lines, "\n") + "\n---\n\n" + strings.TrimSpace(d.Instructions) + "\n"
}

func parseDefinition(id, text string) (*Definition, error) {
	m := frontmatter.FindStringSubmatch(strings.ReplaceAll(text, "\r\n", "\n"))
	if m == nil {
		return nil, errors.New(id + "/" + definitionFile + " has no frontmatter")
	}
	fields := map[string]any{}
	for _, line := range strings.Split(m[1], "\n") {
		colon := strings.Index(line, ":")
		if colon < 1 {
			continue
		}
		raw := strings.TrimSpace(line[colon+1:])
		var value any
		if json.Unmarshal([]byte(raw), &value) != nil {
			value = raw
		}
		fields[strings.TrimSpace(line[:colon])] = value
	}
	str := func(key string) string {
		s, _ := fields[key].(string)
		return s
	}
	number := func(key string, fallback int) int {
		var n float64
		switch v := fields[key].(type) {
		case float64:
			n = v
		case string:
			n, _ = strconv.ParseFloat(strings.TrimSpace(v), 64)
		}
		if n > 0 && !math.IsInf(n, 0) {
			return int(n)
		}
		return fallback
	}
	d := &Definition{
		ID:           id,
		Name:         str("name"),
		StartIn:      str("start-in"),
		Agent:        str("agent"),
		Sandbox:      str("sandbox"),
		State:        str("state"),
		Cap:          number("cap", defaultCap),
		TimeLimit:    number("time-limit", defaultTimeLimit),
		Command:      str("run"),
		Instructions: strings.TrimSpace(m[2]),
	}
	if d.Name == "" {
		d.Name = id
	}
	if p := str("project"); p != "" {
		d.Project = &p
	}
	if raw, ok := fields["triggers"].([]any); ok {
		b, _ := json.Marshal(raw)
		_ = json.Unmarshal(b, &d.Triggers)
	}
	if d.Triggers == nil {
		d.Triggers = []Trigger{}
	}
	if !oneOf(agentIDs, d.Agent) {
		d.Agent = "claude"
	}
	if d.Sandbox == "" {
		d.Sandbox = "default"
	}
	if d.State == "" {
		d.State = "active"
	}
	return d, nil
}

func readDefinition(id string) (*Definition, error) {
	if !validID.MatchString(id) {
		return nil, nil
	}
	b, err := os.ReadFile(filepath.Join(automationDir(id), definitionFile))
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return parseDefinition(id, string(b))
}

func listDefinitions() []*Definition {
	entries, err := os.ReadDir(paths.Automations())
	if err != nil {
		return nil
	}
	var out []*Definition
	for _, e := range entries {
		if d, err := readDefinition(e.Name()); err == nil && d != nil {
			out = append(out, d)
		}
	}
	return out
}

func writeDefinition(d *Definition) error {
	dir := automationDir(d.ID)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	file := filepath.Join(dir, definitionFile)
	if err := os.WriteFile(file+".tmp", []byte(formatDefinition(d)), 0o644); err != nil {
		return err
	}
	if err := os.Rename(file+".tmp", file); err != nil {
		return err
	}
	if _, err := os.Stat(filepath.Join(dir, notesFile)); errors.Is(err, fs.ErrNotExist) {
		return os.WriteFile(filepath.Join(dir, notesFile), nil, 0o644)
	}
	return nil
}

func freeID(name string) string {
	base := slugify(name)
	for n := 1; ; n++ {
		id := base
		if n > 1 {
			prefix := base
			if len(prefix) > 56 {
				prefix = prefix[:56]
			}
			id = prefix + "-" + strconv.Itoa(n)
		}
		if _, err := os.Stat(automationDir(id)); errors.Is(err, fs.ErrNotExist) {
			return id
		}
	}
}

func readNotes(id string) string {
	b, _ := os.ReadFile(notesPath(id))
	return string(b)
}

func writeNotes(id, notes string) error {
	if err := os.MkdirAll(automationDir(id), 0o755); err != nil {
		return err
	}
	return os.WriteFile(notesPath(id), []byte(notes), 0o644)
}
