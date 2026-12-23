// Package auth issues the bearer tokens terminals and chats call the API with.
// A token lives in memory for the life of its session.
package auth

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"strings"
	"sync"
)

type Scope string

const (
	Host    Scope = "host"
	Sandbox Scope = "sandbox"
)

// Context is who a token acts as. Sandbox is set for a command token whose
// command runs in a sandbox its session, often a host shell, does not say.
type Context struct {
	PtyID   string
	Scope   Scope
	Sandbox map[string]any
}

var (
	mu            sync.Mutex
	tokens        = map[string]Context{}
	ptyToToken    = map[string]string{}
	commandTokens = map[string]map[string]bool{}
)

func random() string {
	b := make([]byte, 32)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

// Issue gives ptyID a fresh token, replacing any it had.
func Issue(ptyID string, scope Scope) string {
	mu.Lock()
	defer mu.Unlock()
	if old, ok := ptyToToken[ptyID]; ok {
		delete(tokens, old)
	}
	t := random()
	tokens[t] = Context{PtyID: ptyID, Scope: scope}
	ptyToToken[ptyID] = t
	return t
}

func RegisterStatic(token, ptyID string, scope Scope) {
	mu.Lock()
	defer mu.Unlock()
	if old, ok := ptyToToken[ptyID]; ok {
		delete(tokens, old)
	}
	tokens[token] = Context{PtyID: ptyID, Scope: scope}
	ptyToToken[ptyID] = token
}

// IssueCommand is a sandbox-scoped token for one command inside a session; it dies with the session at the latest.
func IssueCommand(ptyID string, sandbox map[string]any) string {
	mu.Lock()
	defer mu.Unlock()
	t := random()
	tokens[t] = Context{PtyID: ptyID, Scope: Sandbox, Sandbox: sandbox}
	if commandTokens[ptyID] == nil {
		commandTokens[ptyID] = map[string]bool{}
	}
	commandTokens[ptyID][t] = true
	return t
}

func RevokeCommand(ptyID, token string) bool {
	mu.Lock()
	defer mu.Unlock()
	if !commandTokens[ptyID][token] {
		return false
	}
	delete(commandTokens[ptyID], token)
	delete(tokens, token)
	return true
}

func Revoke(ptyID string) {
	mu.Lock()
	defer mu.Unlock()
	if t, ok := ptyToToken[ptyID]; ok {
		delete(tokens, t)
		delete(ptyToToken, ptyID)
	}
	for t := range commandTokens[ptyID] {
		delete(tokens, t)
	}
	delete(commandTokens, ptyID)
}

// TokenOf is the host token a session holds, if any.
func TokenOf(ptyID string) (string, bool) {
	mu.Lock()
	defer mu.Unlock()
	t, ok := ptyToToken[ptyID]
	return t, ok
}

// Verify compares in constant time against every token, so timing leaks no prefix.
func Verify(candidate string) (Context, bool) {
	if candidate == "" {
		return Context{}, false
	}
	mu.Lock()
	defer mu.Unlock()
	c := []byte(candidate)
	for stored, ctx := range tokens {
		s := []byte(stored)
		if len(s) == len(c) && subtle.ConstantTimeCompare(s, c) == 1 {
			return ctx, true
		}
	}
	return Context{}, false
}

func FromHeader(header string) (Context, bool) {
	const prefix = "bearer "
	if len(header) <= len(prefix) || strings.ToLower(header[:len(prefix)]) != prefix {
		return Context{}, false
	}
	return Verify(strings.TrimSpace(header[len(prefix):]))
}
