package terminals

import (
	"encoding/json"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/core"
	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
	"github.com/ouijit/ouijit/ouid-go/internal/paths"
	"github.com/ouijit/ouijit/ouid-go/internal/sessions"
	"github.com/ouijit/ouijit/ouid-go/internal/stableapp"
	"github.com/ouijit/ouijit/ouid-go/internal/store"
)

// A holder gone while ouid runs is started again after this, unless ouid is going down too.
const lostDelay = 3 * time.Second

const divider = "\r\n\x1b[2m── Ouijit restarted this terminal ──\x1b[0m\r\n"

// recoverTerminals reattaches the terminals whose holders still run, without
// waiting on the login shell's environment; ones that start again wait for it.
func recoverTerminals() {
	trackResumeReports()
	gone := reattach()
	endGoneProjects()
	var fromStable []*Record
	if list, _ := stableapp.Take(); len(list) > 0 {
		for _, t := range list {
			fromStable = append(fromStable, stableRecord(t))
		}
	}
	if len(gone)+len(fromStable) > 0 {
		core.EnvLoaded.Wait()
	}
	for _, r := range append(gone, fromStable...) {
		restart(r)
	}
	OnLost(func(r *Record) {
		time.AfterFunc(lostDelay, func() {
			if !core.Stopping() {
				restart(r)
			}
		})
	})
}

func endGoneProjects() {
	var ptys []string
	for _, a := range Active() {
		if projectGone(a.ProjectPath) {
			ptys = append(ptys, a.PtyID)
		}
	}
	chats := chatSessions(projectGone)
	if len(ptys) == 0 && len(chats) == 0 {
		return
	}
	log.Info("ending sessions of a removed project", "terminals", len(ptys), "chats", len(chats))
	for _, id := range ptys {
		Kill(id)
	}
	sessions.End(chats)
}

func stableRecord(t stableapp.Terminal) *Record {
	o := Options{Cwd: t.Cwd(), ProjectPath: t.ProjectPath, TaskID: t.TaskNumber, Cols: 80, Rows: 24}
	if t.WorktreePath != nil {
		o.WorktreePath = *t.WorktreePath
	}
	if t.Label != nil {
		o.Label = *t.Label
	}
	placement, _ := json.Marshal(t.SandboxProvider)
	return &Record{PtyID: generateID("pty"), Options: o, Sandbox: ResolveSandbox(t.ProjectPath, placement)}
}

func isDir(dir string) bool {
	info, err := os.Stat(dir)
	return dir != "" && err == nil && info.IsDir()
}

type task struct {
	status, branch, name, prompt string
	found                        bool
}

func taskByNumber(projectPath string, number int) task {
	var t task
	err := store.DB().QueryRow(`SELECT status, COALESCE(branch, ''), name, COALESCE(prompt, '') FROM tasks
		WHERE project_path = ? AND task_number = ? AND trashed_at IS NULL`, projectPath, number).
		Scan(&t.status, &t.branch, &t.name, &t.prompt)
	t.found = err == nil
	return t
}

// restartCommand is what a restarted terminal runs: its program's resume
// command, else its task's continue hook, else a shell.
func restartCommand(r *Record) (command, cwd string, env map[string]string) {
	o := r.Options
	if resume := loadResumeState(r.PtyID).choose(); resume != nil && resumeEnabled() &&
		(!resume.CwdRequired || (resume.Cwd != nil && isDir(*resume.Cwd))) {
		// The PATH the restarted shell will search, wrappers first, as the program was found before.
		program := resolveOnPath(resume.Argv[0], paths.WrapperBinDir()+":"+hostEnv(r.Sandbox)["PATH"])
		if program != "" {
			words := []string{shellQuote(program)}
			for _, arg := range resume.Argv[1:] {
				words = append(words, shellQuote(arg))
			}
			dir := o.Cwd
			if resume.Cwd != nil && isDir(*resume.Cwd) {
				dir = *resume.Cwd
			}
			return strings.Join(words, " "), dir, nil
		}
	}
	if o.TaskID != nil && o.WorktreePath != "" {
		var hook string
		_ = store.DB().QueryRow(`SELECT command FROM hooks WHERE project_path = ? AND type = 'continue'`, o.project()).Scan(&hook)
		t := taskByNumber(o.project(), *o.TaskID)
		if hook != "" && t.found && t.branch != "" {
			vars := map[string]string{
				"OUIJIT_PROJECT_PATH":  o.project(),
				"OUIJIT_WORKTREE_PATH": o.WorktreePath,
				"OUIJIT_TASK_BRANCH":   t.branch,
				"OUIJIT_TASK_NAME":     t.name,
				"OUIJIT_TASK_NUMBER":   strconv.Itoa(*o.TaskID),
			}
			if t.prompt != "" {
				vars["OUIJIT_TASK_DESCRIPTION"] = t.prompt
				vars["OUIJIT_TASK_PROMPT"] = t.prompt
			}
			return hook, o.Cwd, vars
		}
	}
	return "", o.Cwd, nil
}

func forgetTerminal(r *Record, why string) {
	log.Info("not restarting a terminal", "ptyId", r.PtyID, "why", why)
	forgetRecord(r.PtyID)
	forgetResumeState(r.PtyID)
}

// restart starts a terminal again where it was, in the sandbox it ran in:
// the record carries the resolved sandbox, and a spawn without its backend
// fails, so nothing here can reach the host.
func restart(r *Record) bool {
	o := r.Options
	project := o.project()
	switch {
	case o.IsRunner || o.AskID != "":
		forgetTerminal(r, "a runner")
		return false
	case !isDir(project) || !isDir(o.Cwd):
		forgetTerminal(r, "its folder is gone")
		return false
	case projectGone(project):
		forgetTerminal(r, "its project is gone")
		return false
	}
	if o.TaskID != nil {
		if t := taskByNumber(project, *o.TaskID); !t.found || t.status == "done" {
			forgetTerminal(r, "its task is done")
			return false
		}
	}
	command, cwd, env := restartCommand(r)
	forgetResumeState(r.PtyID)
	resumeMu.Lock()
	delete(resumeStates, r.PtyID)
	resumeMu.Unlock()
	preface := ""
	if screen := loadScreen(r.PtyID); screen != "" {
		preface = screen + "\x1b[?1049l\x1b[0m" + divider
	}
	o.Cwd = cwd
	if env != nil {
		merged := map[string]string{}
		merge(merged, o.Env)
		merge(merged, env)
		o.Env = merged
	}
	result := Spawn(o, r.PtyID, r.Sandbox, SpawnExtras{Command: &command, Preface: preface})
	if !result.Success {
		log.Error("terminal not restarted", "ptyId", r.PtyID, "error", result.Error)
		forgetTerminal(r, "it failed to start")
		return false
	}
	log.Info("restarted a terminal", "ptyId", r.PtyID, "command", command != "")
	ipc.Push("pty:restarted", r.PtyID)
	return true
}

var (
	resumeMu     sync.Mutex
	resumeStates = map[string]*resumeState{}
	scanners     = map[string]*resumeScanner{}
	reportQueues = map[string]chan string{}
)

func stateOf(ptyID string) *resumeState {
	s := resumeStates[ptyID]
	if s == nil {
		s = loadResumeState(ptyID)
		resumeStates[ptyID] = s
	}
	return s
}

func trackResumeReports() {
	if !resumeEnabled() {
		log.Warn("program resume is off: ouid state is not private to this user")
		return
	}
	OnOutput(func(ptyID, data string) {
		resumeMu.Lock()
		scanner := scanners[ptyID]
		if scanner == nil {
			queue := make(chan string, 16)
			reportQueues[ptyID] = queue
			go applyReports(ptyID, queue)
			scanner = &resumeScanner{onBody: func(body string) {
				select {
				case queue <- body:
				default:
				}
			}}
			scanners[ptyID] = scanner
		}
		resumeMu.Unlock()
		scanner.feed(data)
	})
	OnExit(func(ptyID string, _ *Record, _ int) {
		resumeMu.Lock()
		if queue := reportQueues[ptyID]; queue != nil {
			close(queue)
		}
		delete(reportQueues, ptyID)
		delete(scanners, ptyID)
		delete(resumeStates, ptyID)
		resumeMu.Unlock()
		forgetResumeState(ptyID)
	})
	go func() {
		for range time.Tick(ownerCheckMs * time.Millisecond) {
			dropEndedPrograms()
		}
	}()
}

// applyReports applies one terminal's reports one at a time, in the order they arrived.
func applyReports(ptyID string, queue chan string) {
	for body := range queue {
		token, root := resumeToken(ptyID), Pid(ptyID)
		if token == "" || root == 0 {
			continue
		}
		r := readReport(body, token, nowSeconds())
		resumeMu.Lock()
		s := stateOf(ptyID)
		resumeMu.Unlock()
		s.mu.Lock()
		if s.apply(r, root) {
			saveResumeState(ptyID, s)
		}
		s.mu.Unlock()
	}
}

func dropEndedPrograms() {
	if core.Stopping() {
		return
	}
	resumeMu.Lock()
	ids := make([]string, 0, len(resumeStates))
	for id := range resumeStates {
		ids = append(ids, id)
	}
	resumeMu.Unlock()
	for _, id := range ids {
		if !IsActive(id) {
			continue
		}
		resumeMu.Lock()
		s := resumeStates[id]
		resumeMu.Unlock()
		if s == nil {
			continue
		}
		s.mu.Lock()
		if s.dropExited() {
			saveResumeState(id, s)
		}
		s.mu.Unlock()
	}
}
