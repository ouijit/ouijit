package github

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"regexp"
	"strings"
	"time"
)

// MinGhVersion is the first gh with `api --slurp`, which paginated reads need.
const MinGhVersion = "2.48.0"

const ghTimeout = 45 * time.Second

// Error is a failed gh call, its stderr sorted into what the window can show.
type Error struct {
	Kind    string
	Message string
}

func (e *Error) Error() string { return e.Message }

func isNotFound(err error) bool {
	var ge *Error
	return errors.As(err, &ge) && ge.Kind == "not-found"
}

var (
	rateLimited  = regexp.MustCompile(`(?i)rate limit|secondary rate|abuse detection`)
	unauthorized = regexp.MustCompile(`(?i)HTTP 401|Bad credentials|authentication|gh auth login`)
	forbidden    = regexp.MustCompile(`(?i)HTTP 403|Resource not accessible|must have admin`)
	notFound     = regexp.MustCompile(`(?i)HTTP 404|Not Found|Could not resolve to a`)
	network      = regexp.MustCompile(`(?i)ENOTFOUND|ECONNREFUSED|ETIMEDOUT|dial tcp|network is unreachable`)
)

func classify(stderr string, code int) *Error {
	text := strings.TrimSpace(stderr)
	switch {
	case rateLimited.MatchString(text):
		return &Error{"rate-limited", "GitHub rate limit reached. This limit is shared with every tool using your token."}
	case unauthorized.MatchString(text):
		return &Error{"unauthorized", "GitHub rejected the credentials. Run `gh auth login`."}
	case forbidden.MatchString(text):
		return &Error{"forbidden", "Your GitHub token lacks permission for this action."}
	case notFound.MatchString(text):
		return &Error{"not-found", "GitHub returned 404 for that resource."}
	case network.MatchString(text):
		return &Error{"network", "Could not reach GitHub."}
	case code == 127 || strings.Contains(text, "ENOENT"):
		return &Error{"gh-missing", "The `gh` CLI is not installed or not on PATH."}
	}
	msg := ""
	for _, l := range strings.Split(text, "\n") {
		if strings.TrimSpace(l) != "" {
			msg = strings.TrimSpace(strings.TrimPrefix(strings.TrimLeft(l, " \t"), "gh:"))
			break
		}
	}
	if msg == "" {
		msg = "gh command failed"
	}
	return &Error{"unknown", msg}
}

// A busy inbox must not fork twenty gh processes at once.
var slots = make(chan struct{}, 4)

// ghEnv keeps gh from prompting or printing an update banner into the JSON it writes.
func ghEnv(id *Identity) []string {
	env := append(os.Environ(), "GH_PROMPT_DISABLED=1", "GH_NO_UPDATE_NOTIFIER=1", "CLICOLOR=0", "NO_COLOR=1")
	if id != nil && id.Host != defaultHost {
		env = append(env, "GH_HOST="+id.Host)
	}
	return env
}

type ghOptions struct {
	identity *Identity
	cwd      string
	input    *string
}

func runGh(args []string, o ghOptions) (string, error) {
	slots <- struct{}{}
	defer func() { <-slots }()
	ctx, cancel := context.WithTimeout(context.Background(), ghTimeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, "gh", args...)
	cmd.Dir = o.cwd
	cmd.Env = ghEnv(o.identity)
	if o.input != nil {
		cmd.Stdin = strings.NewReader(*o.input)
	}
	var stdout, stderr bytes.Buffer
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	if err := cmd.Run(); err != nil {
		code := 0
		var ee *exec.ExitError
		if errors.As(err, &ee) {
			code = ee.ExitCode()
		} else if errors.Is(err, exec.ErrNotFound) {
			code = 127
		}
		text := stderr.String()
		if text == "" {
			text = err.Error()
		}
		return "", classify(text, code)
	}
	return stdout.String(), nil
}

func parseJSON(raw, context string, v any) error {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return &Error{"unknown", "gh returned no output for " + context}
	}
	if err := json.Unmarshal([]byte(trimmed), v); err != nil {
		return &Error{"unknown", "gh returned unparseable output for " + context}
	}
	return nil
}

type restOptions struct {
	method   string
	body     any
	paginate bool
}

func ghRestRaw(path string, id *Identity, o restOptions) (string, error) {
	args := []string{"api", path}
	if o.method != "" && o.method != "GET" {
		args = append(args, "--method", o.method)
	}
	if o.paginate {
		args = append(args, "--paginate", "--slurp")
	}
	opts := ghOptions{identity: id}
	if o.body != nil {
		args = append(args, "--input", "-")
		b, _ := json.Marshal(o.body)
		s := string(b)
		opts.input = &s
	}
	return runGh(args, opts)
}

func ghRest(path string, id *Identity, o restOptions, v any) error {
	raw, err := ghRestRaw(path, id, o)
	if err != nil {
		return err
	}
	if o.paginate {
		var pages []json.RawMessage
		if err := parseJSON(raw, path, &pages); err != nil {
			return err
		}
		var flat []json.RawMessage
		for _, p := range pages {
			var items []json.RawMessage
			if json.Unmarshal(p, &items) == nil {
				flat = append(flat, items...)
			} else {
				flat = append(flat, p)
			}
		}
		b, _ := json.Marshal(flat)
		return json.Unmarshal(b, v)
	}
	return parseJSON(raw, path, v)
}

var notFoundGraphql = regexp.MustCompile(`(?i)Could not resolve to|NOT_FOUND`)
var rateGraphql = regexp.MustCompile(`(?i)rate limit`)

// ghGraphql sends variables with -f for strings and -F otherwise, so a branch
// called "2" is not sent as an Int.
func ghGraphql(query string, variables map[string]any, id *Identity, v any) error {
	args := []string{"api", "graphql", "-f", "query=" + query}
	for key, value := range variables {
		if s, ok := value.(string); ok {
			args = append(args, "-f", key+"="+s)
		} else {
			args = append(args, "-F", fmt.Sprintf("%s=%v", key, value))
		}
	}
	raw, err := runGh(args, ghOptions{identity: id})
	if err != nil {
		return err
	}
	var response struct {
		Data   json.RawMessage `json:"data"`
		Errors []struct {
			Message string `json:"message"`
		} `json:"errors"`
	}
	if err := parseJSON(raw, "graphql", &response); err != nil {
		return err
	}
	if len(response.Errors) > 0 {
		var msgs []string
		for _, e := range response.Errors {
			msgs = append(msgs, e.Message)
		}
		message := strings.Join(msgs, "; ")
		kind := "unknown"
		if notFoundGraphql.MatchString(message) {
			kind = "not-found"
		} else if rateGraphql.MatchString(message) {
			kind = "rate-limited"
		}
		return &Error{kind, message}
	}
	if len(response.Data) == 0 || string(response.Data) == "null" {
		return &Error{"unknown", "GitHub returned an empty GraphQL response"}
	}
	if v == nil {
		return nil
	}
	return json.Unmarshal(response.Data, v)
}

var ghVersionPattern = regexp.MustCompile(`gh version (\d+\.\d+\.\d+)`)

type ghProbe struct {
	installed bool
	version   string
	versionOK bool
}

func probeGh() ghProbe {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, "gh", "--version").Output()
	if err != nil {
		return ghProbe{}
	}
	m := ghVersionPattern.FindStringSubmatch(string(out))
	if m == nil {
		return ghProbe{installed: true}
	}
	return ghProbe{installed: true, version: m[1], versionOK: versionAtLeast(m[1], MinGhVersion)}
}

func probeGhAuth() bool {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "gh", "auth", "status")
	cmd.Env = ghEnv(nil)
	return cmd.Run() == nil
}

func versionAtLeast(have, want string) bool {
	h, w := strings.Split(have, "."), strings.Split(want, ".")
	for i := 0; i < 3; i++ {
		a, b := 0, 0
		if i < len(h) {
			a, _ = parseInt(h[i])
		}
		if i < len(w) {
			b, _ = parseInt(w[i])
		}
		if a != b {
			return a > b
		}
	}
	return true
}
