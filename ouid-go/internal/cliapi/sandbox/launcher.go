package sandbox

import (
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"unicode"

	"github.com/ouijit/ouijit/ouid-go/internal/paths"
)

const noCommand = "No sandbox command configured. Set one in Project Settings ▸ Sandbox ▸ Custom, or run `ouijit settings sandbox set --launcher <command>`."

// Tokenize splits a launcher command into words as a POSIX shell reads them,
// and nothing more: no variables, globs or ~.
func Tokenize(command string) ([]string, error) {
	var tokens []string
	var current strings.Builder
	inWord := false
	var quote rune
	runes := []rune(command)
	for i := 0; i < len(runes); i++ {
		ch := runes[i]
		switch {
		case quote == '\'':
			if ch == '\'' {
				quote = 0
			} else {
				current.WriteRune(ch)
			}
		case quote == '"':
			if ch == '"' {
				quote = 0
			} else if ch == '\\' && i+1 < len(runes) && strings.ContainsRune("\"\\$`\n", runes[i+1]) {
				i++
				current.WriteRune(runes[i])
			} else {
				current.WriteRune(ch)
			}
		case ch == '\'' || ch == '"':
			quote = ch
			inWord = true
		case ch == '\\':
			if i+1 >= len(runes) {
				return nil, errors.New("Sandbox command ends with a dangling backslash")
			}
			i++
			current.WriteRune(runes[i])
			inWord = true
		case unicode.IsSpace(ch):
			if inWord {
				tokens = append(tokens, current.String())
				current.Reset()
				inWord = false
			}
		default:
			current.WriteRune(ch)
			inWord = true
		}
	}
	if quote != 0 {
		kind := "double"
		if quote == '\'' {
			kind = "single"
		}
		return nil, fmt.Errorf("Sandbox command has an unterminated %s quote", kind)
	}
	if inWord {
		tokens = append(tokens, current.String())
	}
	return tokens, nil
}

// CommandTokens vets a launcher: it runs on the host before any boundary
// exists, so it must not be a path the sandboxed agent could have written.
func CommandTokens(command string, forbiddenRoots []string) ([]string, error) {
	tokens, err := Tokenize(command)
	if err != nil {
		return nil, err
	}
	if len(tokens) > 0 && strings.HasPrefix(tokens[0], "~/") {
		tokens[0] = filepath.Join(paths.Home(), tokens[0][2:])
	}
	if len(tokens) == 0 || tokens[0] == "" {
		return nil, errors.New(noCommand)
	}
	file := tokens[0]
	if strings.Contains(file, "/") && !filepath.IsAbs(file) {
		return nil, fmt.Errorf("Sandbox command %q is a relative path; it would resolve inside the task worktree, which the sandboxed agent can edit. Use an absolute path or a name on PATH.", file)
	}
	for _, root := range forbiddenRoots {
		if filepath.IsAbs(file) && inside(file, root) {
			return nil, fmt.Errorf("Sandbox command %q lives inside %s, which the sandboxed agent can edit. Install the launcher outside the worktree.", file, root)
		}
	}
	return tokens, nil
}

func inside(file, root string) bool {
	rel, err := filepath.Rel(root, file)
	return err == nil && rel != ".." && !strings.HasPrefix(rel, "../") && !filepath.IsAbs(rel)
}

// Launch is a program to run, its arguments and what it adds to the environment.
type Launch struct {
	File string            `json:"file"`
	Args []string          `json:"args"`
	Env  map[string]string `json:"env"`
}

// CustomLaunch wraps a launch in the project's launcher: `<launcher> [args] -- <file> [args]`.
func CustomLaunch(command string, launch Launch, forbiddenRoots []string) (Launch, error) {
	tokens, err := CommandTokens(command, forbiddenRoots)
	if err != nil {
		return Launch{}, err
	}
	args := append(append(append([]string{}, tokens[1:]...), "--", launch.File), launch.Args...)
	return Launch{File: tokens[0], Args: args, Env: launch.Env}, nil
}
