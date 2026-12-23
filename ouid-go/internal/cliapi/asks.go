package cliapi

import (
	"regexp"
	"strings"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/api"
	"github.com/ouijit/ouijit/ouid-go/internal/logx"
	"github.com/ouijit/ouijit/ouid-go/internal/store"
	"github.com/ouijit/ouijit/ouid-go/internal/window"
)

const (
	askWait       = 10 * time.Minute
	maxAskMessage = 200
)

var log = logx.Scope("cliapi")

// Asking is reachable at the lowest CLI access because the caller chooses
// nothing that runs: the user reads the command and presses Run, or nothing happens.
func init() {
	api.Handle("POST", "ask/run", func(r *api.Request) (any, error) {
		ask, err := askRun(r)
		if err != nil {
			return nil, err
		}
		return askUser(r, ask), nil
	}, api.Sandboxed(api.Read))
	api.Handle("GET", "ask/:id", askReadBack, api.Sandboxed(api.Read))
}

var safeShellWord = regexp.MustCompile(`^[\w@%+=:,./-]+$`)

// shellJoin is an argv as one line a POSIX shell splits back into the same words.
func shellJoin(argv []string) string {
	out := make([]string, len(argv))
	for i, arg := range argv {
		if safeShellWord.MatchString(arg) {
			out[i] = arg
		} else {
			out[i] = "'" + strings.ReplaceAll(arg, "'", `'\''`) + "'"
		}
	}
	return strings.Join(out, " ")
}

type script struct{ id, name, command string }

func projectScripts(project string) []script {
	rows, err := store.DB().Query(`SELECT id, name, command FROM scripts WHERE project_path = ? ORDER BY sort_order`, project)
	if err != nil {
		return nil
	}
	defer rows.Close()
	var out []script
	for rows.Next() {
		var s script
		if rows.Scan(&s.id, &s.name, &s.command) == nil {
			out = append(out, s)
		}
	}
	return out
}

func findScript(project, wanted string) (script, bool) {
	all := projectScripts(project)
	for _, s := range all {
		if s.id == wanted {
			return s, true
		}
	}
	for _, s := range all {
		if s.name == wanted {
			return s, true
		}
	}
	return script{}, false
}

func stringArgv(v any) ([]string, bool) {
	list, ok := v.([]any)
	if !ok || len(list) == 0 {
		return nil, false
	}
	out := make([]string, len(list))
	for i, a := range list {
		s, ok := a.(string)
		if !ok {
			return nil, false
		}
		out[i] = s
	}
	return out, true
}

func askRun(r *api.Request) (AskRun, error) {
	s, err := callerContext(r)
	if err != nil {
		return AskRun{}, err
	}
	cwd := root(s)
	wait := r.Body["wait"] == true
	if name, _ := r.Body["script"].(string); name != "" {
		named, ok := findScript(s.ProjectPath, name)
		if !ok {
			return AskRun{}, api.Errorf(404, "No script named %s", name)
		}
		ask := AskRun{Command: named.command, ScriptName: named.name, Cwd: cwd, Wait: wait}
		ask.File, ask.RunCommand = fileItRuns(named.command, cwd)
		return ask, nil
	}
	argv, ok := stringArgv(r.Body["argv"])
	if !ok {
		return AskRun{}, api.Errorf(400, "Ask to run a script by name, or a command after --")
	}
	ask := AskRun{Command: shellJoin(argv), Cwd: cwd, Wait: wait}
	ask.File, ask.RunCommand = fileItRuns(ask.Command, cwd)
	return ask, nil
}

func askMessage(r *api.Request) string {
	message, _ := r.Body["message"].(string)
	message = strings.TrimSpace(message)
	if runes := []rune(message); len(runes) > maxAskMessage {
		message = string(runes[:maxAskMessage])
	}
	return message
}

func askUser(r *api.Request, ask AskRun) map[string]any {
	from := callerTerminal(r.Caller.PtyID)
	sandboxed := false
	if isHomeChat(r.Caller.PtyID) {
		s, _ := context(r.Caller.PtyID)
		sandboxed = len(s.Sandbox) > 0
	}
	id := HoldCardAsk(from, ask, askMessage(r), func(answer Answer, quiet bool) {
		if !ask.Wait && !quiet {
			TellAsker(from, ask, answer, quiet)
		}
	}, sandboxed)
	wait := time.Duration(0)
	if ask.Wait {
		wait = askWait
	}
	out := map[string]any{"command": ask.Command, "cwd": ask.Cwd}
	for k, v := range AnswerWithin(id, wait) {
		out[k] = v
	}
	return out
}

// HoldCardAsk is a command an agent asks to run outside its sandbox. It waits
// here for the user; approved, it runs beside the card that asked, which only
// the window can start, and the window reports its end.
func HoldCardAsk(from string, ask AskRun, message string, onSettled func(Answer, bool), sandboxed bool) string {
	var id string
	id = Hold(Decision{From: from, Ask: ask, Message: message, Sandboxed: sandboxed}, func(choice Choice) {
		if choice.Kind == "decline" {
			return
		}
		ran := window.AskRun(map[string]any{"askId": id, "fromPtyId": from, "ask": ask, "privately": choice.Privately})
		if !ran.OK() {
			log.Warn("approved ask did not run", "from", from, "error", ran.Error())
		}
		if started, _ := ran["started"].(string); started != "running" {
			state := "declined"
			if ran.OK() && started == "opened" {
				state = "opened"
			}
			StartedAs(id, state)
		}
	}, onSettled)
	return id
}

// holdOpen is a page a sandboxed agent asks to open in a preview, which could reach anything the host can.
func holdOpen(from, onto, url, cwd, message string) {
	var id string
	id = Hold(Decision{From: from, Ask: AskRun{Command: url, Cwd: cwd, URL: url}, Message: message}, func(choice Choice) {
		if choice.Kind == "decline" {
			return
		}
		opened := window.Panel(map[string]any{"ptyId": onto, "action": "add", "kind": "browser", "value": url})
		if !opened.OK() {
			log.Warn("approved preview did not open", "from", from, "error", opened.Error())
		}
		state := "declined"
		if opened.OK() {
			state = "opened"
		}
		StartedAs(id, state)
	}, nil)
}

func askReadBack(r *api.Request) (any, error) {
	decision, answer, ok := lookupAsk(r.Params["id"])
	if !ok || (decision.From != r.Caller.PtyID && decision.From != callerTerminal(r.Caller.PtyID)) {
		return nil, api.Errorf(404, "No ask with that id")
	}
	out := map[string]any{"command": decision.Ask.Command, "cwd": decision.Ask.Cwd}
	for k, v := range answer {
		out[k] = v
	}
	return out, nil
}
