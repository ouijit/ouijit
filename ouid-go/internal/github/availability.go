package github

import (
	"encoding/json"
	"net/url"
	"regexp"
	"strings"
	"sync"

	"github.com/ouijit/ouijit/ouid-go/internal/health"
	"github.com/ouijit/ouijit/ouid-go/internal/store"
)

const defaultHost = "github.com"

type Identity struct {
	Host  string `json:"host"`
	Owner string `json:"owner"`
	Repo  string `json:"repo"`
}

func (id Identity) slug() string { return id.Owner + "/" + id.Repo }

var scpRemote = regexp.MustCompile(`^(?:([^@/]+)@)?([^/:]+):(.+)$`)

// parseRemoteURL reads a GitHub repo out of an scp-style, ssh:// or https://
// remote; anything not owner/repo is nil.
func parseRemoteURL(raw string) *Identity {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil
	}
	if m := scpRemote.FindStringSubmatch(trimmed); m != nil && !strings.Contains(trimmed, "://") {
		return fromHostAndPath(m[2], m[3])
	}
	u, err := url.Parse(trimmed)
	if err != nil {
		return nil
	}
	switch u.Scheme {
	case "ssh", "git", "http", "https":
	default:
		return nil
	}
	return fromHostAndPath(u.Hostname(), u.Path)
}

var dotGit = regexp.MustCompile(`(?i)\.git$`)

func fromHostAndPath(host, path string) *Identity {
	path = strings.TrimLeft(path, "/")
	path = dotGit.ReplaceAllString(path, "")
	path = strings.TrimRight(path, "/")
	var segments []string
	for _, s := range strings.Split(path, "/") {
		if s != "" {
			segments = append(segments, s)
		}
	}
	if len(segments) != 2 {
		return nil
	}
	host = strings.ToLower(host)
	if host == "ssh.github.com" || host == "www.github.com" {
		host = defaultHost
	}
	return &Identity{Host: host, Owner: segments[0], Repo: segments[1]}
}

var identities sync.Map

func repoIdentity(project string) *Identity {
	if cached, ok := identities.Load(project); ok {
		return cached.(*Identity)
	}
	out, err := git(project, "remote", "get-url", "origin")
	var id *Identity
	if err == nil {
		id = parseRemoteURL(out)
	}
	identities.Store(project, id)
	return id
}

func flagOn(project, flag string) bool {
	raw, ok := store.GlobalSetting("experimental:" + project)
	if !ok || raw == "" {
		return false
	}
	var flags map[string]any
	if json.Unmarshal([]byte(raw), &flags) != nil {
		return false
	}
	return truthy(flags[flag])
}

func truthy(v any) bool {
	switch t := v.(type) {
	case nil:
		return false
	case bool:
		return t
	case float64:
		return t != 0
	case string:
		return t != ""
	}
	return true
}

type Availability struct {
	Available bool      `json:"available"`
	Reason    string    `json:"reason,omitempty"`
	Message   string    `json:"message,omitempty"`
	Identity  *Identity `json:"identity,omitempty"`
}

var (
	authMu sync.Mutex
	authed *bool
)

func ghHealth(recheck bool) health.Status {
	if recheck {
		return health.Check()
	}
	return health.Current()
}

// gh auth status is a network call, so it is asked the first time anything
// needs it and then kept, unless a recheck asks again.
func ghAuthenticated(recheck bool) bool {
	authMu.Lock()
	defer authMu.Unlock()
	if recheck || authed == nil {
		ok := probeGhAuth()
		authed = &ok
	}
	return *authed
}

func GetAvailability(project string, recheck bool) Availability {
	if !flagOn(project, "github") {
		return Availability{Reason: "flag-off"}
	}
	if recheck {
		identities.Delete(project)
	}
	h := ghHealth(recheck)
	if !h.Gh {
		return Availability{Reason: "gh-missing", Message: "The GitHub CLI is not installed. Install it from cli.github.com, then reopen this panel."}
	}
	if !h.GhVersionOk {
		version := h.GhVersion
		if version == "" {
			version = "an unknown version"
		}
		return Availability{Reason: "gh-too-old", Message: "The GitHub CLI is " + version + "; this needs 2.48.0 or newer."}
	}
	if !ghAuthenticated(recheck) {
		return Availability{Reason: "gh-unauthenticated", Message: "The GitHub CLI is not signed in. Run `gh auth login` in a terminal, then refresh."}
	}
	id := repoIdentity(project)
	if id == nil {
		return Availability{Reason: "no-remote", Message: "This project has no `origin` remote pointing at a GitHub repository."}
	}
	return Availability{Available: true, Identity: id}
}

// requireIdentity is the gate every gh call passes: a flag that is off or a
// missing gh never reaches one.
func requireIdentity(project string) (*Identity, error) {
	a := GetAvailability(project, false)
	if !a.Available || a.Identity == nil {
		kind := "unknown"
		if a.Reason == "gh-unauthenticated" {
			kind = "unauthorized"
		}
		msg := a.Message
		if msg == "" {
			msg = "GitHub is not available for this project"
		}
		return nil, &Error{kind, msg}
	}
	return a.Identity, nil
}

func identityIfAvailable(project string) *Identity {
	a := GetAvailability(project, false)
	if !a.Available {
		return nil
	}
	return a.Identity
}

// RepoSlug is owner/repo of the project's origin on GitHub, or "" where it has none.
func RepoSlug(project string) string {
	if id := repoIdentity(project); id != nil {
		return id.slug()
	}
	return ""
}
