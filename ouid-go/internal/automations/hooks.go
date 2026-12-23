package automations

import (
	"strings"

	"github.com/ouijit/ouijit/ouid-go/internal/sessions"
)

// AgentSession is what a run with instructions asks the chats slice to start.
type AgentSession struct {
	ID           string
	Agent        string
	ProjectPath  string
	Cwd          string
	Label        string
	Instructions string
	// Sandbox is the provider ("nono", "custom") and the settings folder, or nil for the host.
	Sandbox map[string]any
}

// AgentDriver is how runs reach agent sessions; the chats slice sets Agents.
// A session's status is heard from its chat:event pushes: running and awaiting
// while it works or waits on the user, idle once its turn ends, exited or
// error when it stops.
type AgentDriver interface {
	// Start starts the session in the background, as role "automation"; an error says why it would not.
	Start(AgentSession) error
	Prompt(sessionID, text string) error
	Interrupt(sessionID string)
	Stop(sessionID string)
	// Ending is how the turn ended: its last assistant message, or the error notice after it.
	Ending(sessionID string) (failed bool, text string)
	Transcript(sessionID string) string
}

var Agents AgentDriver

// SandboxLaunch wraps a command to run in a sandbox (spec's "provider" and
// "settings"); the terminals slice sets it. Without it a sandboxed run fails.
var SandboxLaunch func(argv, env []string, spec map[string]any, projectPath, cwd string) ([]string, []string, string, error)

// Set by the follows and chats slices: Chat following what a call created, and
// hearing when an automation it follows starts failing.
var (
	Follow       = func(by, subject string) {}
	Unfollow     = func(subject string) {}
	WakeFollower = func(subject, text, note string) {}
	DeleteChat   = deleteChatRows
	// ChatRole is a live chat's role: "card" for a task's or project's, "home", "automation".
	ChatRole = func(sessionID string) string {
		s, ok := sessions.Get(sessionID)
		switch {
		case !ok || s.Surface != "chat":
			return ""
		case strings.HasPrefix(sessionID, "auto-"):
			return "automation"
		case strings.HasPrefix(sessionID, "home-") || s.ProjectPath == "":
			return "home"
		}
		return "card"
	}
)

func automationKey(id string) string { return "automation:" + id }

// PRNews is a change to a pull request the github slice saw, for PRChanged.
type PRNews struct {
	ProjectPath string
	Change      string
	ID          string
	Words       string
	Number      int
	Title       string
	Author      string
	URL         string
	IsMine      bool
}

// PRChanged raises pr-changed for the automations that hear it; the github
// slice calls it for changes in WatchedPRProjects.
func PRChanged(n PRNews) {
	raise(event{
		On:      "pr-changed",
		Project: n.ProjectPath,
		Key:     projectName(n.ProjectPath) + n.ID,
		Words:   n.Words,
		Change:  n.Change,
		Mine:    n.IsMine,
		Details: map[string]any{"pullRequest": n.Number, "title": n.Title, "author": n.Author, "url": n.URL, "change": n.Change},
	})
}

// WatchedPRProjects is where some active automation hears pull request changes; any project's means every one.
func WatchedPRProjects() []string {
	var filters []Trigger
	for _, d := range listDefinitions() {
		if d.State != "active" {
			continue
		}
		for _, t := range d.Triggers {
			if t.Kind == "event" && t.On == "pr-changed" {
				filters = append(filters, t)
			}
		}
	}
	if len(filters) == 0 {
		return nil
	}
	local := map[string]bool{}
	var all []string
	for _, p := range allProjects() {
		local[p.Path] = true
		all = append(all, p.Path)
	}
	seen := map[string]bool{}
	var out []string
	for _, t := range filters {
		if t.Project == "" {
			return all
		}
		if local[t.Project] && !seen[t.Project] {
			seen[t.Project] = true
			out = append(out, t.Project)
		}
	}
	return out
}
