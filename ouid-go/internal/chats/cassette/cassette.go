// Package cassette plays back an agent's recorded stdio in place of the agent,
// for test runs (OUIJIT_E2E_CHAT). ouid runs itself as the stand-in process,
// so a driver, and the Claude helper, talk to it as to the real binary.
//
// Replay is gated rather than strictly ordered: each recorded agent line waits
// until as many client lines have arrived as had before it was recorded, and a
// response waits for the request it answers. Ids the client mints are mapped
// from the recording onto the live run. The format and rules are
// src/chat/cassette.ts's.
package cassette

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"
)

const flag = "--replay-cassette"

type Entry struct {
	Dir  string   `json:"dir"`
	Line string   `json:"line"`
	T    *float64 `json:"t"`
}

type Cassette struct {
	Agent   string  `json:"agent"`
	Version string  `json:"version"`
	Entries []Entry `json:"entries"`
	Exit    *int    `json:"exit"`
}

func init() {
	if len(os.Args) > 3 && os.Args[1] == flag {
		os.Exit(replay(os.Args[2], os.Args[3]))
	}
}

func pathFor(spec string, index int) string {
	if index == 0 {
		return spec + ".json"
	}
	return fmt.Sprintf("%s.%d.json", spec, index+1)
}

func Load(file string) (*Cassette, error) {
	b, err := os.ReadFile(file)
	if err != nil {
		return nil, err
	}
	var c Cassette
	return &c, json.Unmarshal(b, &c)
}

var (
	mu      sync.Mutex
	spawned int
)

// Spec is the recording every agent process replays, or "" outside a test run that set one.
func Spec() string { return os.Getenv("OUIJIT_E2E_CHAT") }

// Next is the command line that replays the next agent process's cassette.
func Next(spec, cwd string) (string, []string, error) {
	mu.Lock()
	index := spawned
	spawned++
	mu.Unlock()
	file := pathFor(spec, index)
	if _, err := os.Stat(file); err != nil {
		return "", nil, fmt.Errorf("no cassette recorded for agent process %d", index+1)
	}
	exe, err := os.Executable()
	if err != nil {
		return "", nil, err
	}
	return exe, []string{flag, file, cwd}, nil
}

// StandIn puts a `claude` reporting the recorded version first on PATH, and a
// config folder of the run's own, as the driver checks both though the
// process is replaced.
func StandIn(spec string) error {
	first, err := Load(pathFor(spec, 0))
	if err != nil {
		return fmt.Errorf("No recording at %s: %w", spec, err)
	}
	version := first.Version
	if version == "" {
		version = "99.0.0"
	}
	bin, err := os.MkdirTemp("", "ouijit-e2e-agent-")
	if err != nil {
		return err
	}
	script := fmt.Sprintf("#!/bin/sh\necho \"%s\"\n", version)
	if err := os.WriteFile(filepath.Join(bin, "claude"), []byte(script), 0o755); err != nil {
		return err
	}
	_ = os.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	config, err := os.MkdirTemp("", "ouijit-e2e-claude-")
	if err != nil {
		return err
	}
	return os.Setenv("CLAUDE_CONFIG_DIR", config)
}

type output struct {
	line    string
	gate    int
	answers string
	t       *float64
}

func parse(line string) map[string]any {
	var m map[string]any
	if json.Unmarshal([]byte(line), &m) != nil {
		return nil
	}
	return m
}

func str(v any) string {
	switch t := v.(type) {
	case nil:
		return ""
	case string:
		return t
	case float64:
		b, _ := json.Marshal(t)
		return string(b)
	}
	b, _ := json.Marshal(v)
	return string(b)
}

func signature(m map[string]any) string {
	if m == nil {
		return "raw"
	}
	if method, ok := m["method"].(string); ok {
		return "m:" + method
	}
	if req, ok := m["request"].(map[string]any); ok {
		if sub, ok := req["subtype"].(string); ok {
			return "c:" + sub
		}
	}
	if m["type"] == "control_response" {
		resp, _ := m["response"].(map[string]any)
		return "r:" + str(resp["request_id"])
	}
	_, hasResult := m["result"]
	_, hasError := m["error"]
	if hasResult || hasError {
		return "r:" + str(m["id"])
	}
	return "t:" + jsString(m["type"])
}

func jsString(v any) string {
	if v == nil {
		return "undefined"
	}
	return str(v)
}

var idKeys = map[string]bool{"id": true, "request_id": true, "uuid": true, "clientUserMessageId": true}

func collectIDs(v any, prefix string, out map[string]string) {
	switch t := v.(type) {
	case []any:
		for i, item := range t {
			collectIDs(item, fmt.Sprintf("%s[%d]", prefix, i), out)
		}
	case map[string]any:
		for k, inner := range t {
			at := prefix + "." + k
			switch iv := inner.(type) {
			case string:
				if idKeys[k] {
					out[at] = iv
					continue
				}
			case float64:
				if idKeys[k] {
					out[at] = str(iv)
					continue
				}
			}
			collectIDs(inner, at, out)
		}
	}
}

func answers(m map[string]any) string {
	if m == nil {
		return ""
	}
	if _, ok := m["method"].(string); ok {
		return ""
	}
	if m["type"] == "control_response" {
		resp, _ := m["response"].(map[string]any)
		return "\x00" + str(resp["request_id"])
	}
	id, hasID := m["id"]
	if m["type"] == "response" && hasID {
		return "\x00" + str(id)
	}
	_, hasResult := m["result"]
	_, hasError := m["error"]
	if (hasResult || hasError) && hasID {
		return "\x00" + str(id)
	}
	return ""
}

const maxPacedGap = 1500 * time.Millisecond

func isHTTP(line string) bool {
	return strings.HasPrefix(line, `{"http":`) || strings.HasPrefix(line, `{"sse":`)
}

// replay stands in for one agent process: it reads the client's lines on
// stdin and writes the recording's on stdout, at its pace.
func replay(file, cwd string) int {
	c, err := Load(file)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	home, _ := os.UserHomeDir()
	if h := os.Getenv("HOME"); h != "" {
		home = h
	}
	var recordedIn []Entry
	var outputs []output
	seenIn := 0
	for _, e := range c.Entries {
		if e.Dir == "in" {
			seenIn++
			if !isHTTP(e.Line) {
				recordedIn = append(recordedIn, e)
			}
			continue
		}
		outputs = append(outputs, output{e.Line, seenIn, answers(parse(e.Line)), e.T})
	}
	var (
		lock     sync.Mutex
		consumed = map[int]bool{}
		ids      = map[string]string{}
		answered = map[string]bool{}
		received int
		cursor   int
		anchor   = struct {
			real time.Time
			t    float64
		}{time.Now(), 0}
		timer *time.Timer
		out   = bufio.NewWriter(os.Stdout)
		done  = make(chan int, 1)
	)
	substitute := func(line string) string {
		line = strings.ReplaceAll(line, "__CWD__", cwd)
		line = strings.ReplaceAll(line, "__HOME__", home)
		for recorded, actual := range ids {
			if recorded != actual {
				line = strings.ReplaceAll(line, `"`+recorded+`"`, `"`+actual+`"`)
				line = strings.ReplaceAll(line, ":"+recorded+",", ":"+actual+",")
			}
		}
		return line
	}
	var pump func()
	pump = func() {
		for cursor < len(outputs) {
			next := outputs[cursor]
			if isHTTP(next.line) {
				cursor++
				continue
			}
			if received < next.gate {
				return
			}
			if next.answers != "" && !answered[next.answers[1:]] {
				return
			}
			if next.t != nil {
				gap := time.Duration((*next.t - anchor.t) * float64(time.Millisecond))
				if gap < 0 {
					gap = 0
				}
				if gap > maxPacedGap {
					gap = maxPacedGap
				}
				due := anchor.real.Add(gap)
				if wait := time.Until(due); wait > 0 {
					if timer == nil {
						timer = time.AfterFunc(wait, func() {
							lock.Lock()
							defer lock.Unlock()
							timer = nil
							pump()
						})
					}
					return
				}
				anchor.real, anchor.t = time.Now(), *next.t
			}
			cursor++
			_, _ = out.WriteString(substitute(next.line) + "\n")
			_ = out.Flush()
		}
		if c.Exit != nil {
			select {
			case done <- *c.Exit:
			default:
			}
		}
	}
	lock.Lock()
	pump()
	lock.Unlock()

	go func() {
		reader := bufio.NewReaderSize(os.Stdin, 1<<20)
		for {
			line, err := reader.ReadString('\n')
			line = strings.TrimRight(line, "\r\n")
			if strings.TrimSpace(line) != "" {
				lock.Lock()
				message := parse(line)
				sig := signature(message)
				for i, e := range recordedIn {
					if consumed[i] || signature(parse(e.Line)) != sig {
						continue
					}
					consumed[i] = true
					if e.T != nil {
						anchor.real, anchor.t = time.Now(), *e.T
					}
					recordedIDs, liveIDs := map[string]string{}, map[string]string{}
					collectIDs(parse(e.Line), "", recordedIDs)
					collectIDs(message, "", liveIDs)
					for at, value := range recordedIDs {
						if actual, ok := liveIDs[at]; ok {
							ids[value] = actual
						}
					}
					if key, ok := recordedIDs[".id"]; ok {
						answered[key] = true
					} else if key, ok := recordedIDs[".request_id"]; ok {
						answered[key] = true
					}
					received++
					break
				}
				pump()
				lock.Unlock()
			}
			if err != nil {
				done <- 0
				return
			}
		}
	}()
	signals := make(chan os.Signal, 1)
	signal.Notify(signals, syscall.SIGTERM, syscall.SIGINT, syscall.SIGHUP)
	select {
	case code := <-done:
		return code
	case <-signals:
		return 143
	}
}
