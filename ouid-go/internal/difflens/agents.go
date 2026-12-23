package difflens

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/health"
)

// A preset has to keep the repository's own configuration from loading (a
// diff being read must not turn into hooks and MCP servers being run), leave
// no tool to call (a headless run cannot answer an approval), and hold the
// reply to the schema. An agent that cannot do all three is not here.
//
//	claude  `--safe-mode` loads none of the repository's hooks, skills,
//	        plugins, MCP servers or CLAUDE.md; `--tools ""` leaves nothing to
//	        call; the reply comes back under `structured_output`.
//	codex   `--ignore-user-config` and `--ignore-rules` drop the config and
//	        execpolicy files, `-s read-only` is the sandbox, and `-o` writes the
//	        final message to a file, since stdout is a banner and a log.
//	pi      has no schema flag: the `--no-*` flags drop the repository's
//	        extensions, skills and AGENTS.md, and `--tools` leaves only the
//	        extension's tool, whose arguments pi checks against the schema.
type agent struct {
	id, label string
	args      []string
	schemaVia string
}

var agents = []agent{
	{"claude", "Claude Code", []string{"-p", "--safe-mode", "--tools", "", "--output-format", "json"}, "inline"},
	{"codex", "Codex", []string{"exec", "-", "--ephemeral", "--ignore-user-config", "--ignore-rules",
		"--skip-git-repo-check", "-s", "read-only"}, "file"},
	{"pi", "pi", []string{"-p", "--mode", "json", "--no-session", "--offline", "--no-extensions", "--no-skills",
		"--no-prompt-templates", "--no-context-files", "--no-themes", "--no-approve", "--tools", "submit",
		"--system-prompt", "Answer by calling submit once."}, "tool"},
}

// resolveAgent is the chosen preset, or else the first installed; nil when
// none is, so the failure names no binary that was only assumed.
func resolveAgent(chosen string) *agent {
	for i := range agents {
		if agents[i].id == chosen {
			return &agents[i]
		}
	}
	installed := health.Current()
	for i, ok := range []bool{installed.Claude, installed.Codex, installed.Pi} {
		if ok {
			return &agents[i]
		}
	}
	return nil
}

const lensSchema = `{"type":"object","properties":{"groups":{"type":"array","items":{"type":"object","properties":{"title":{"type":"string","description":"Names this part of the change — a noun phrase, not a sentence. Under about 35 characters."},"summary":{"type":["string","null"],"description":"One line on why these belong together"},"slices":{"type":"array","items":{"type":"object","properties":{"path":{"type":"string","description":"A path from the file list, exactly as given"},"ranges":{"type":["array","null"],"description":"New-file line ranges, or null to claim the whole file","items":{"type":"array","items":{"type":"integer"},"minItems":2,"maxItems":2}}},"required":["path","ranges"],"additionalProperties":false}}},"required":["title","summary","slices"],"additionalProperties":false}}},"required":["groups"],"additionalProperties":false}`

// submitExtension is loaded by pi with `--extension`. pi checks a tool's
// arguments against `parameters` before `execute` runs, and `terminate` ends
// the run there rather than asking the model for a closing message.
const submitExtension = `import { readFileSync, writeFileSync } from 'node:fs';

export default function (pi) {
  pi.registerTool({
    name: 'submit',
    label: 'Submit',
    description: 'Submit the grouping. Call exactly once.',
    parameters: JSON.parse(readFileSync(process.env.OUIJIT_LENS_SCHEMA, 'utf8')),
    async execute(_id, params) {
      writeFileSync(process.env.OUIJIT_LENS_ANSWER, JSON.stringify(params));
      return { content: [{ type: 'text', text: 'Submitted.' }], details: undefined, terminate: true };
    },
  });
}
`

const (
	runTimeout     = 5 * time.Minute
	maxOutputBytes = 2_000_000
)

// runAgent answers with the grouping as stored, `{"groups":[…]}`.
func runAgent(ctx context.Context, a *agent, prompt string) (string, error) {
	started := time.Now()
	// Outside any repository, so there is nothing for the agent to discover
	// however its isolation flags are renamed next.
	room, err := os.MkdirTemp("", "ouijit-lens-")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(room)

	args := append([]string{}, a.args...)
	answerFile := filepath.Join(room, "lens.json")
	schemaFile := filepath.Join(room, "schema.json")
	var env []string
	switch a.schemaVia {
	case "inline":
		args = append(args, "--json-schema", lensSchema)
	case "file":
		if err := os.WriteFile(schemaFile, []byte(lensSchema), 0o644); err != nil {
			return "", err
		}
		args = append(args, "--output-schema", schemaFile, "-o", answerFile)
	default:
		extension := filepath.Join(room, "submit.ts")
		if err := os.WriteFile(schemaFile, []byte(lensSchema), 0o644); err != nil {
			return "", err
		}
		if err := os.WriteFile(extension, []byte(submitExtension), 0o644); err != nil {
			return "", err
		}
		args = append(args, "--extension", extension)
		env = []string{"OUIJIT_LENS_SCHEMA=" + schemaFile, "OUIJIT_LENS_ANSWER=" + answerFile}
	}
	log.Info("lens run starting", "command", a.id, "promptChars", len(prompt))

	output, err := capture(ctx, a.id, args, prompt, room, env)
	if err != nil {
		log.Warn("lens run failed to complete", "command", a.id, "ms", time.Since(started).Milliseconds(), "error", err.Error())
		return "", err
	}
	var answer string
	if a.schemaVia == "inline" {
		answer = fromEnvelope(output)
	} else if body, err := os.ReadFile(answerFile); err == nil {
		answer = string(bytes.TrimSpace(body))
	}
	log.Info("lens agent replied", "command", a.id, "ms", time.Since(started).Milliseconds(), "bytes", len(output))
	if answer == "" {
		if a.schemaVia == "tool" {
			return "", fmt.Errorf("%s finished without submitting a grouping.", a.label)
		}
		return "", fmt.Errorf("No grouping in the reply. It ended: %s", tail(output))
	}
	groups := parseLens(answer)
	if groups == nil {
		return "", errors.New("The reply had no usable groups in it.")
	}
	return jsJSON(map[string]any{"groups": groups}), nil
}

// fromEnvelope is claude's `structured_output`, the schema-checked object.
func fromEnvelope(output string) string {
	var envelope struct {
		StructuredOutput  json.RawMessage `json:"structured_output"`
		IsError           any             `json:"is_error"`
		PermissionDenials []any           `json:"permission_denials"`
	}
	if json.Unmarshal(bytes.TrimSpace([]byte(output)), &envelope) != nil {
		return ""
	}
	if len(envelope.PermissionDenials) > 0 {
		log.Warn("lens run asked for a tool", "denials", len(envelope.PermissionDenials))
	}
	if truthy(envelope.IsError) || len(envelope.StructuredOutput) == 0 || string(envelope.StructuredOutput) == "null" {
		return ""
	}
	return string(envelope.StructuredOutput)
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

func tail(output string) string {
	trimmed := []rune(string(bytes.TrimSpace([]byte(output))))
	if len(trimmed) > 300 {
		return "…" + string(trimmed[len(trimmed)-300:])
	}
	if len(trimmed) == 0 {
		return "(nothing at all)"
	}
	return string(trimmed)
}

type limited struct {
	buf   bytes.Buffer
	limit int
}

func (l *limited) Write(p []byte) (int, error) {
	if l.buf.Len() < l.limit {
		l.buf.Write(p)
	}
	return len(p), nil
}

// capture runs the agent with the prompt on stdin and no shell between: the
// prompt is a whole diff, full of what a shell would interpret.
func capture(ctx context.Context, command string, args []string, stdin, dir string, env []string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, runTimeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, command, args...)
	cmd.Dir = dir
	cmd.Env = append(append(os.Environ(), env...), "OUIJIT_LENS=1")
	cmd.Stdin = bytes.NewBufferString(stdin)
	// An agent that ignores SIGTERM would outlive the window that asked for it.
	cmd.Cancel = func() error { return cmd.Process.Signal(syscall.SIGTERM) }
	cmd.WaitDelay = 2 * time.Second
	stdout, stderr := &limited{limit: maxOutputBytes}, &limited{limit: 8_000}
	cmd.Stdout, cmd.Stderr = stdout, stderr

	err := cmd.Run()
	out := stdout.buf.String()
	switch {
	case errors.Is(err, exec.ErrNotFound):
		return "", fmt.Errorf("%s is not on PATH. Pick another agent under Lenses.", command)
	case errors.Is(ctx.Err(), context.DeadlineExceeded):
		return "", fmt.Errorf("%s did not answer within %d minutes", command, int(runTimeout.Minutes()))
	case ctx.Err() != nil:
		return "", errors.New("Cancelled")
	case cmd.ProcessState == nil:
		return "", err
	}
	log.Info("lens agent exited", "command", command, "code", cmd.ProcessState.ExitCode(), "stdout", len(out), "stderr", stderr.buf.Len())
	// Some agents exit non-zero on a warning they have already answered through.
	if err != nil && len(bytes.TrimSpace([]byte(out))) == 0 {
		code := cmd.ProcessState.ExitCode()
		if detail := bytes.TrimSpace(stderr.buf.Bytes()); len(detail) > 0 {
			return "", fmt.Errorf("%s exited %d: %s", command, code, tail(string(detail)))
		}
		return "", fmt.Errorf("%s exited %d", command, code)
	}
	return out, nil
}
