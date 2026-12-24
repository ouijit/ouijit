package projects

import (
	"bufio"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
	"github.com/ouijit/ouijit/ouid-go/internal/paths"
)

type RepoIdentity struct {
	Host  string `json:"host"`
	Owner string `json:"owner"`
	Repo  string `json:"repo"`
}

func (r RepoIdentity) slug() string { return r.Owner + "/" + r.Repo }

type CloneJob struct {
	ProjectPath string       `json:"projectPath"`
	Name        string       `json:"name"`
	Identity    RepoIdentity `json:"identity"`
	Status      string       `json:"status"`
	Phase       string       `json:"phase"`
	Percent     *int         `json:"percent"`
	Detail      *string      `json:"detail"`
	StartedAt   int64        `json:"startedAt"`
	Error       string       `json:"error,omitempty"`
	Output      string       `json:"output,omitempty"`
	NoAccess    bool         `json:"noAccess,omitempty"`
}

type cloneProgress struct {
	phase   string
	percent *int
	detail  *string
}

var (
	measured   = regexp.MustCompile(`^(?:remote:\s*)?([A-Za-z][A-Za-z ]*?):\s+(\d+)%\s+\(\d+/\d+\)(.*)$`)
	unmeasured = regexp.MustCompile(`^(?:remote:\s*)?([A-Za-z][A-Za-z ]*?):\s+\d+(?:$|,)`)
	leadComma  = regexp.MustCompile(`^,\s*`)
	doneSuffix = regexp.MustCompile(`,?\s*done\.$`)
	refused    = regexp.MustCompile(`(?i)authentication|permission denied|could not read Username|HTTP 401|HTTP 403`)
	notFound   = regexp.MustCompile(`(?i)not found|could not resolve to a|could not read from remote|HTTP 404`)
	offline    = regexp.MustCompile(`(?i)could not resolve host|network is unreachable|connection refused|ETIMEDOUT`)
)

func parseCloneProgress(line string) *cloneProgress {
	trimmed := strings.TrimSpace(line)
	if m := measured.FindStringSubmatch(trimmed); m != nil {
		percent, _ := strconv.Atoi(m[2])
		p := &cloneProgress{phase: m[1], percent: &percent}
		if detail := strings.TrimSpace(doneSuffix.ReplaceAllString(leadComma.ReplaceAllString(m[3], ""), "")); detail != "" {
			p.detail = &detail
		}
		return p
	}
	if m := unmeasured.FindStringSubmatch(trimmed); m != nil {
		return &cloneProgress{phase: m[1]}
	}
	return nil
}

func cloneErrorMessage(stderr string, id RepoIdentity) string {
	switch {
	case refused.MatchString(stderr):
		return fmt.Sprintf("GitHub refused access to %s. Run `gh auth login` in a terminal.", id.slug())
	case notFound.MatchString(stderr):
		return fmt.Sprintf("%s was not found. Check the name, or run `gh auth login` if it is private.", id.slug())
	case offline.MatchString(stderr):
		return "Could not reach GitHub."
	case strings.Contains(stderr, "ENOENT") || strings.Contains(stderr, "executable file not found"):
		return "Git is required. Install via `xcode-select --install` (macOS) or your package manager (Linux)."
	}
	lines := strings.Split(stderr, "\n")
	for i := len(lines) - 1; i >= 0; i-- {
		if l := strings.TrimSpace(lines[i]); l != "" {
			return l
		}
	}
	return fmt.Sprintf("Could not clone %s.", id.slug())
}

// onAnotherMachine is an ouid run without --local: it serves another computer over SSH.
func onAnotherMachine() bool {
	for _, a := range os.Args[1:] {
		if a == "--local" {
			return false
		}
	}
	return true
}

func cloneEnv(id RepoIdentity) []string {
	env := append(os.Environ(), "GH_PROMPT_DISABLED=1", "GH_NO_UPDATE_NOTIFIER=1", "CLICOLOR=0", "NO_COLOR=1",
		"GIT_TERMINAL_PROMPT=0", "GIT_SSH_COMMAND=ssh -o BatchMode=yes")
	if id.Host != "github.com" {
		env = append(env, "GH_HOST="+id.Host)
	}
	if onAnotherMachine() {
		forwarded := filepath.Join(paths.OuidDir(), "agent.sock")
		if _, err := os.Stat(forwarded); err == nil {
			env = append(env, "SSH_AUTH_SOCK="+forwarded)
		}
	}
	return env
}

func ghSignedIn() bool {
	cmd := exec.Command("gh", "auth", "status")
	cmd.Env = cloneEnv(RepoIdentity{Host: "github.com"})
	done := make(chan error, 1)
	if err := cmd.Start(); err != nil {
		return false
	}
	go func() { done <- cmd.Wait() }()
	select {
	case err := <-done:
		return err == nil
	case <-time.After(15 * time.Second):
		_ = cmd.Process.Kill()
		return false
	}
}

func cloneCommands(id RepoIdentity, staging string) (viaGh bool, commands [][]string) {
	_, err := exec.LookPath("gh")
	gh := err == nil
	viaGhCmd := []string{"gh", "repo", "clone", id.slug(), staging, "--", "--progress"}
	if !onAnotherMachine() {
		if gh {
			return true, [][]string{viaGhCmd}
		}
		return false, [][]string{{"git", "clone", "--progress", "https://" + id.Host + "/" + id.slug() + ".git", staging}}
	}
	if gh && ghSignedIn() {
		return true, [][]string{viaGhCmd}
	}
	return false, [][]string{
		{"git", "clone", "--progress", "git@" + id.Host + ":" + id.slug() + ".git", staging},
		{"git", "clone", "--progress", "https://" + id.Host + "/" + id.slug() + ".git", staging},
	}
}

type cloneEntry struct {
	job      CloneJob
	mu       sync.Mutex
	canceled bool
	proc     *os.Process
	tail     string
}

var (
	clonesMu sync.Mutex
	clones   = map[string]*cloneEntry{}
	order    []string
)

func listClones() []CloneJob {
	clonesMu.Lock()
	defer clonesMu.Unlock()
	out := []CloneJob{}
	for _, p := range order {
		if e, ok := clones[p]; ok {
			out = append(out, e.job)
		}
	}
	return out
}

func publishClones() { ipc.Push("clone:changed", listClones(), paths.Home()) }

func isCurrent(e *cloneEntry) bool { return clones[e.job.ProjectPath] == e }

func updateClone(e *cloneEntry, f func(job *CloneJob) bool) {
	clonesMu.Lock()
	changed := isCurrent(e) && f(&e.job)
	clonesMu.Unlock()
	if changed {
		publishClones()
	}
}

func forgetClone(e *cloneEntry) {
	clonesMu.Lock()
	current := isCurrent(e)
	if current {
		delete(clones, e.job.ProjectPath)
		for i, p := range order {
			if p == e.job.ProjectPath {
				order = append(order[:i], order[i+1:]...)
				break
			}
		}
	}
	clonesMu.Unlock()
	if current {
		publishClones()
	}
}

const cloneTakenFormat = "A folder named %s already exists in that location"

func startClone(id RepoIdentity, parentDir *string, replacing string) map[string]any {
	parent, target, problem := newProjectPath(id.Repo, parentDir)
	switch problem {
	case "relative-parent":
		return map[string]any{"success": false, "error": "The project location must be an absolute path"}
	case "escapes-parent":
		return map[string]any{"success": false, "error": "Invalid repository name"}
	case "taken":
		return map[string]any{"success": false, "error": fmt.Sprintf(cloneTakenFormat, id.Repo)}
	}
	e := &cloneEntry{job: CloneJob{
		ProjectPath: target, Name: id.Repo, Identity: id, Status: "cloning", Phase: "Connecting",
		StartedAt: time.Now().UnixMilli(),
	}}
	clonesMu.Lock()
	if _, busy := clones[target]; busy && target != replacing {
		clonesMu.Unlock()
		return map[string]any{"success": false, "error": filepath.Base(target) + " is already being cloned"}
	}
	if _, listed := clones[target]; !listed {
		order = append(order, target)
	}
	clones[target] = e
	clonesMu.Unlock()
	publishClones()
	go runClone(e, filepath.Join(parent, "."+id.Repo+".cloning"))
	return map[string]any{"success": true, "projectPath": target}
}

func (e *cloneEntry) isCanceled() bool {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.canceled
}

func runClone(e *cloneEntry, staging string) {
	id := e.job.Identity
	_ = os.RemoveAll(staging)
	_ = os.MkdirAll(filepath.Dir(staging), 0o755)
	if e.isCanceled() {
		forgetClone(e)
		return
	}
	viaGh, commands := cloneCommands(id, staging)
	failure := ""
	failed := false
	for _, command := range commands {
		code, stderr, err := e.attempt(command, id)
		if e.isCanceled() {
			_ = os.RemoveAll(staging)
			forgetClone(e)
			return
		}
		if err != nil {
			stderr, code = err.Error(), -1
		}
		if code == 0 {
			failed = false
			break
		}
		failure, failed = stderr, true
		_ = os.RemoveAll(staging)
	}
	if failed {
		message, noAccess := cloneErrorMessage(failure, id), false
		if onAnotherMachine() && !viaGh && (refused.MatchString(failure) || notFound.MatchString(failure)) {
			message = fmt.Sprintf("No access to %s: gh is not signed in, and GitHub accepted no SSH key.", id.slug())
			noAccess = true
		}
		e.fail(message, noAccess)
		return
	}
	if err := os.Rename(staging, e.job.ProjectPath); err != nil {
		_ = os.RemoveAll(staging)
		e.fail(cloneErrorMessage(err.Error(), id), false)
		return
	}
	if err := registerProduced(e.job.ProjectPath, "cloned"); err != nil {
		e.fail(err.Error(), false)
		return
	}
	clonesMu.Lock()
	current := isCurrent(e)
	clonesMu.Unlock()
	if !current {
		return
	}
	ipc.Push("clone:landed", e.job.ProjectPath)
	forgetClone(e)
}

func (e *cloneEntry) fail(message string, noAccess bool) {
	e.mu.Lock()
	output := e.tail
	e.mu.Unlock()
	updateClone(e, func(job *CloneJob) bool {
		job.Status, job.Error, job.Output, job.NoAccess = "failed", message, output, noAccess
		return true
	})
}

const stderrTail = 8 * 1024

func lastBytes(s string, n int) string {
	if len(s) > n {
		return s[len(s)-n:]
	}
	return s
}

func splitProgressLines(data []byte, atEOF bool) (int, []byte, error) {
	for i, b := range data {
		if b == '\n' || b == '\r' {
			return i + 1, data[:i], nil
		}
	}
	if atEOF && len(data) > 0 {
		return len(data), data, nil
	}
	return 0, nil, nil
}

func (e *cloneEntry) attempt(command []string, id RepoIdentity) (int, string, error) {
	cmd := exec.Command(command[0], command[1:]...)
	cmd.Env = cloneEnv(id)
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	pipe, err := cmd.StderrPipe()
	if err != nil {
		return -1, "", err
	}
	e.mu.Lock()
	if e.canceled {
		e.mu.Unlock()
		return -1, "", nil
	}
	if err := cmd.Start(); err != nil {
		e.mu.Unlock()
		return -1, "", errors.New("spawn " + command[0] + " ENOENT")
	}
	e.proc = cmd.Process
	e.mu.Unlock()

	var stderr strings.Builder
	read := make(chan struct{})
	go func() {
		defer close(read)
		scanner := bufio.NewScanner(io.Reader(pipe))
		scanner.Split(splitProgressLines)
		for scanner.Scan() {
			line := scanner.Text()
			e.mu.Lock()
			e.tail = lastBytes(e.tail+line+"\n", stderrTail)
			e.mu.Unlock()
			stderr.WriteString(line + "\n")
			if p := parseCloneProgress(line); p != nil {
				e.progress(*p)
			}
		}
	}()
	// git's transport helper can hold the pipe open after git itself exits.
	exited := make(chan error, 1)
	go func() { exited <- cmd.Wait() }()
	err = <-exited
	select {
	case <-read:
	case <-time.After(250 * time.Millisecond):
	}
	if cmd.ProcessState == nil {
		return -1, lastBytes(stderr.String(), stderrTail), err
	}
	return cmd.ProcessState.ExitCode(), lastBytes(stderr.String(), stderrTail), nil
}

func equalPtr[T comparable](a, b *T) bool {
	return (a == nil && b == nil) || (a != nil && b != nil && *a == *b)
}

func (e *cloneEntry) progress(p cloneProgress) {
	updateClone(e, func(job *CloneJob) bool {
		if job.Phase == p.phase && equalPtr(job.Percent, p.percent) && equalPtr(job.Detail, p.detail) {
			return false
		}
		job.Phase, job.Percent, job.Detail = p.phase, p.percent, p.detail
		return true
	})
}

func cancelClone(projectPath string) {
	clonesMu.Lock()
	e, ok := clones[projectPath]
	clonesMu.Unlock()
	if !ok {
		return
	}
	e.mu.Lock()
	e.canceled = true
	proc := e.proc
	e.mu.Unlock()
	if proc != nil {
		_ = syscall.Kill(-proc.Pid, syscall.SIGTERM)
		time.AfterFunc(2*time.Second, func() { _ = syscall.Kill(-proc.Pid, syscall.SIGKILL) })
	}
	clonesMu.Lock()
	failed := e.job.Status == "failed"
	clonesMu.Unlock()
	if failed {
		forgetClone(e)
	}
}

func retryClone(projectPath string) map[string]any {
	clonesMu.Lock()
	e, ok := clones[projectPath]
	clonesMu.Unlock()
	if !ok {
		return map[string]any{"success": false, "error": "That clone is no longer listed"}
	}
	clonesMu.Lock()
	status, identity := e.job.Status, e.job.Identity
	clonesMu.Unlock()
	if status != "failed" {
		return map[string]any{"success": false, "error": "That clone is still running"}
	}
	parent := filepath.Dir(projectPath)
	return startClone(identity, &parent, projectPath)
}

func init() {
	ipc.Handle("clone:start", func(a ipc.Args) (any, error) {
		var options struct {
			Repo      RepoIdentity `json:"repo"`
			ParentDir *string      `json:"parentDir"`
		}
		_ = a.Bind(0, &options)
		return startClone(options.Repo, options.ParentDir, ""), nil
	})
	ipc.Handle("clone:list", func(ipc.Args) (any, error) { return listClones(), nil })
	ipc.Handle("clone:cancel", func(a ipc.Args) (any, error) {
		cancelClone(a.String(0))
		return nil, nil
	})
	ipc.Handle("clone:retry", func(a ipc.Args) (any, error) { return retryClone(a.String(0)), nil })
}
