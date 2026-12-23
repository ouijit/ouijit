package gitops

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/board"
	"github.com/ouijit/ouijit/ouid-go/internal/logx"
)

var (
	log           = logx.Scope("editor")
	windowsSuffix = regexp.MustCompile(`(?i)\.(exe|cmd|bat)$`)
)

type editorOpenResult struct {
	Success bool   `json:"success"`
	Reason  string `json:"reason,omitempty"`
	Editor  string `json:"editor,omitempty"`
}

// openFileInEditor runs the project's registered editor command on the file,
// rather than whichever editor happens to be running.
func openFileInEditor(project, workspaceRoot, file string, line int) editorOpenResult {
	full := file
	if !filepath.IsAbs(full) {
		full = filepath.Join(workspaceRoot, file)
	}
	hook, ok := board.HookOf(project, "editor")
	if !ok || hook.Command == "" {
		return editorOpenResult{Reason: "no-editor"}
	}
	if _, err := os.Stat(full); err != nil {
		return editorOpenResult{Reason: "missing-file"}
	}
	first, _, _ := strings.Cut(hook.Command, " ")
	editor := filepath.Base(first)
	log.Info("opening file", "filePath", file, "line", line, "editor", editor)

	argv := splitCommand(hook.Command)
	if len(argv) == 0 {
		return editorOpenResult{Reason: "launch-failed", Editor: editor}
	}
	cmd := exec.Command(argv[0], append(argv[1:], editorArgs(argv[0], full, line)...)...)
	if err := launch(cmd); err != nil {
		log.Warn("editor launch failed", "target", full, "editor", editor, "failure", err.Error())
		return editorOpenResult{Reason: "launch-failed", Editor: editor}
	}
	return editorOpenResult{Success: true}
}

// launch reports a failure only if the editor shows it within 150 ms: a GUI
// editor's launcher returns at once, a terminal one never does.
func launch(cmd *exec.Cmd) error {
	if err := cmd.Start(); err != nil {
		return err
	}
	exited := make(chan error, 1)
	go func() { exited <- cmd.Wait() }()
	select {
	case err := <-exited:
		return err
	case <-time.After(150 * time.Millisecond):
		return nil
	}
}

// editorArgs is how each editor takes a file and line, as launch-editor
// spells them; an editor it does not know gets the file alone.
func editorArgs(editor, file string, line int) []string {
	if line <= 0 {
		return []string{file}
	}
	l := fmt.Sprint(line)
	switch windowsSuffix.ReplaceAllString(filepath.Base(editor), "") {
	case "atom", "Atom", "Atom Beta", "subl", "sublime", "sublime_text", "wstorm", "charm", "zed":
		return []string{file + ":" + l + ":1"}
	case "notepad++":
		return []string{"-n" + l, "-c1", file}
	case "vim", "mvim":
		return []string{"+call cursor(" + l + ", 1)", file}
	case "joe", "gvim":
		return []string{"+" + l, file}
	case "emacs", "emacsclient":
		return []string{"+" + l + ":1", file}
	case "rmate", "mate", "mine":
		return []string{"--line", l, file}
	case "code", "Code", "code-insiders", "Code - Insiders", "codium", "trae", "antigravity", "cursor", "vscodium", "VSCodium":
		return []string{"-r", "-g", file + ":" + l + ":1"}
	case "appcode", "clion", "clion64", "idea", "idea64", "phpstorm", "phpstorm64", "pycharm", "pycharm64",
		"rubymine", "rubymine64", "webstorm", "webstorm64", "goland", "goland64", "rider", "rider64":
		return []string{"--line", l, "--column", "1", file}
	}
	return []string{file}
}

// splitCommand splits a command line as a POSIX shell would split words,
// honouring quotes and backslashes, without expanding anything.
func splitCommand(s string) []string {
	var words []string
	var word strings.Builder
	inWord := false
	var quote rune
	escaped := false
	for _, r := range s {
		switch {
		case escaped:
			word.WriteRune(r)
			escaped = false
		case quote != 0:
			switch {
			case r == quote:
				quote = 0
			case r == '\\' && quote == '"':
				escaped = true
			default:
				word.WriteRune(r)
			}
		case r == '\\':
			escaped, inWord = true, true
		case r == '\'' || r == '"':
			quote, inWord = r, true
		case r == ' ' || r == '\t' || r == '\n':
			if inWord {
				words = append(words, word.String())
				word.Reset()
				inWord = false
			}
		default:
			word.WriteRune(r)
			inWord = true
		}
	}
	if inWord {
		words = append(words, word.String())
	}
	return words
}
