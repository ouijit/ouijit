package machines

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"regexp"
	"sort"
	"strings"

	"github.com/ouijit/ouijit/ouid-go/internal/paths"
)

type sshBlock struct {
	patterns []string
	options  map[string]string
}

var sshWords = regexp.MustCompile(`\s+|=`)

func sshConfigFile() string { return filepath.Join(paths.Home(), ".ssh", "config") }

// sshBlocks are the Host blocks of ~/.ssh/config and what it includes, in the order ssh reads them.
func sshBlocks(configFile string) []*sshBlock {
	current := &sshBlock{patterns: []string{"*"}, options: map[string]string{}}
	blocks := []*sshBlock{current}
	seen := map[string]bool{}
	var read func(file string)
	read = func(file string) {
		if seen[file] {
			return
		}
		seen[file] = true
		text, err := os.ReadFile(file)
		if err != nil {
			return
		}
		for _, raw := range strings.Split(string(text), "\n") {
			var words []string
			for _, w := range sshWords.Split(strings.TrimSpace(raw), -1) {
				if w != "" {
					words = append(words, w)
				}
			}
			if len(words) == 0 || strings.HasPrefix(words[0], "#") {
				continue
			}
			keyword, rest := strings.ToLower(words[0]), words[1:]
			switch keyword {
			case "host":
				current = &sshBlock{patterns: rest, options: map[string]string{}}
				blocks = append(blocks, current)
			case "match":
				current = &sshBlock{options: map[string]string{}}
				blocks = append(blocks, current)
			case "include":
				for _, pattern := range rest {
					if strings.HasPrefix(pattern, "~/") {
						pattern = filepath.Join(paths.Home(), pattern[2:])
					}
					if !filepath.IsAbs(pattern) {
						pattern = filepath.Join(paths.Home(), ".ssh", pattern)
					}
					for _, match := range globFiles(pattern) {
						read(match)
					}
				}
			default:
				if _, set := current.options[keyword]; !set && len(rest) > 0 {
					current.options[keyword] = strings.Join(rest, " ")
				}
			}
		}
	}
	read(configFile)
	return blocks
}

func globFiles(pattern string) []string {
	if !strings.ContainsAny(pattern, "*?") {
		return []string{pattern}
	}
	found, _ := filepath.Glob(pattern)
	sort.Strings(found)
	return found
}

func globMatch(pattern, text string) bool {
	re := regexp.QuoteMeta(pattern)
	re = strings.ReplaceAll(re, `\*`, ".*")
	re = strings.ReplaceAll(re, `\?`, ".")
	ok, _ := regexp.MatchString("(?i)^"+re+"$", text)
	return ok
}

func (b *sshBlock) applies(alias string) bool {
	any := false
	for _, p := range b.patterns {
		if strings.HasPrefix(p, "!") {
			if globMatch(p[1:], alias) {
				return false
			}
		} else if globMatch(p, alias) {
			any = true
		}
	}
	return any
}

// sshHosts are the aliases ~/.ssh/config names, wildcards left out.
func sshHosts(blocks []*sshBlock) []string {
	var hosts []string
	seen := map[string]bool{}
	for _, b := range blocks {
		for _, name := range b.patterns {
			if !strings.ContainsAny(name, "*?!") && !seen[name] {
				seen[name] = true
				hosts = append(hosts, name)
			}
		}
	}
	return hosts
}

type sshHost struct {
	Host   string `json:"host"`
	Target string `json:"target"`
}

func sshHostTargets() []sshHost {
	blocks := sshBlocks(sshConfigFile())
	out := []sshHost{}
	for _, h := range sshHosts(blocks) {
		out = append(out, sshHost{h, resolveTarget(h, blocks)})
	}
	return out
}

func username() string {
	if u, err := user.Current(); err == nil {
		return u.Username
	}
	return os.Getenv("USER")
}

// resolveTarget is the user@hostname[:port] ssh would reach alias at, the first value for each option winning.
func resolveTarget(alias string, blocks []*sshBlock) string {
	option := func(name string) (string, bool) {
		for _, b := range blocks {
			if v, ok := b.options[name]; ok && b.applies(alias) {
				return v, true
			}
		}
		return "", false
	}
	u, ok := option("user")
	if !ok {
		u = username()
	}
	hostname := alias
	if h, ok := option("hostname"); ok {
		hostname = strings.ReplaceAll(h, "%h", alias)
	}
	target := u + "@" + hostname
	if port, ok := option("port"); ok && port != "22" {
		target += ":" + port
	}
	return target
}

var trailingPort = regexp.MustCompile(`:\d+$`)

// targetOf is where a machine kept under host is reached: as ~/.ssh/config resolves it, or as typed.
func targetOf(host string, blocks []*sshBlock) string {
	if strings.Contains(host, "@") {
		return host
	}
	dest, port := destination(host)
	resolved := resolveTarget(dest, blocks)
	if port != "" {
		return trailingPort.ReplaceAllString(resolved, "") + ":" + port
	}
	return resolved
}

var machineTarget = regexp.MustCompile(`^(?:[A-Za-z0-9._-]+@)?[A-Za-z0-9_][A-Za-z0-9._-]*(?::\d{1,5})?$`)

// parseMachineTarget reads [user@]host[:port]; "" for anything ssh could take as an option.
func parseMachineTarget(text string) string {
	trimmed := strings.TrimPrefix(strings.TrimSpace(text), "ssh://")
	trimmed = strings.TrimRight(trimmed, "/")
	if machineTarget.MatchString(trimmed) {
		return trimmed
	}
	return ""
}

var portSuffix = regexp.MustCompile(`:(\d{1,5})$`)

func destination(host string) (dest, port string) {
	if m := portSuffix.FindStringSubmatch(host); m != nil {
		return host[:len(host)-len(m[1])-1], m[1]
	}
	return host, ""
}

// controlPath is the socket of the one login every connection to host rides
// on. sun_path is short, so it is named by a hash.
func controlPath(host string) string {
	sum := sha256.Sum256([]byte(host))
	return filepath.Join(paths.OuidDir(), "ssh-"+hex.EncodeToString(sum[:])[:12])
}

func sshProgram() string {
	if p := os.Getenv("OUIJIT_SSH"); p != "" {
		return p
	}
	return "ssh"
}

func sshArgs(host string, options ...string) []string {
	dest, port := destination(host)
	args := append([]string{"-S", controlPath(host)}, options...)
	if port != "" {
		args = append(args, "-p", port)
	}
	return append(args, dest)
}

// sshCommand runs command there. BatchMode: nothing here can answer a prompt,
// so a machine that wants a password or a new host key fails at once.
func sshCommand(host, command string, forwardAgent bool) *exec.Cmd {
	options := []string{"-o", "ControlMaster=no", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10",
		"-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=4"}
	if forwardAgent {
		options = append(options, "-A")
	}
	options = append(options, "-T")
	return exec.Command(sshProgram(), append(sshArgs(host, options...), command)...)
}

type sshError struct {
	stderr string
	code   int
}

func (e *sshError) Error() string {
	lines := strings.Split(strings.TrimSpace(e.stderr), "\n")
	if last := lines[len(lines)-1]; last != "" {
		return last
	}
	return fmt.Sprintf("ssh exited %d", e.code)
}

func exitCode(err error) int {
	var exit *exec.ExitError
	if errors.As(err, &exit) {
		return exit.ExitCode()
	}
	return -1
}

func sshRun(host, command string, input io.Reader, m *machine) (string, error) {
	cmd := sshCommand(host, command, false)
	var out, errOut bytes.Buffer
	cmd.Stdout, cmd.Stderr, cmd.Stdin = &out, &errOut, input
	if err := cmd.Start(); err != nil {
		return "", err
	}
	if m != nil {
		m.track(cmd)
		defer m.untrack(cmd)
	}
	if err := cmd.Wait(); err != nil {
		return out.String(), &sshError{stderr: errOut.String(), code: exitCode(err)}
	}
	return out.String(), nil
}

var loginNeeded = regexp.MustCompile(`(?i)too many authentication failures|permission denied.*(?:publickey|keyboard-interactive|password)|host key verification failed|remote host identification has changed|passphrase`)

func needsLogin(stderr string) bool { return loginNeeded.MatchString(stderr) }

func matches(pattern, text string) bool {
	ok, _ := regexp.MatchString("(?i)"+pattern, text)
	return ok
}

// loginWhy is what ssh wanted that it could not ask for, in its own terms.
func loginWhy(stderr string) string {
	switch {
	case matches("passphrase", stderr):
		return "ssh asked for your key passphrase"
	case matches("identification has changed", stderr):
		return "its host key has changed"
	case matches("host key", stderr):
		return "its host key isn't known yet"
	case matches("password|keyboard-interactive", stderr) && !matches("publickey", stderr):
		return "ssh asked for a password"
	}
	return "ssh couldn't log in with your keys"
}

var plainWord = regexp.MustCompile(`^[A-Za-z0-9_./=@:,+-]+$`)

func shellQuote(text string) string {
	if plainWord.MatchString(text) {
		return text
	}
	return "'" + strings.ReplaceAll(text, "'", `'\''`) + "'"
}

// posix runs script as POSIX sh whatever the login shell there is.
func posix(script string) string { return "sh -c " + shellQuote(script) }
