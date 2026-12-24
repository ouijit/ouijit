package core

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/api"
	"github.com/ouijit/ouijit/ouid-go/internal/auth"
	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
	"github.com/ouijit/ouijit/ouid-go/internal/logx"
	"github.com/ouijit/ouijit/ouid-go/internal/paths"
	"github.com/ouijit/ouijit/ouid-go/internal/server"
	"github.com/ouijit/ouijit/ouid-go/internal/store"
)

// RestartExit asks whoever runs ouid to start it again: launchd's KeepAlive, or the app.
const RestartExit = 75

var log = logx.Scope("ouid")

type Options struct {
	UserData     string
	Worktrees    string
	Resources    string
	AppResources string
	ExitWith     int
	Bridge       bool
}

func ParseArgs(argv []string) Options {
	value := func(name string) string {
		prefix := "--" + name + "="
		for _, a := range argv {
			if strings.HasPrefix(a, prefix) {
				return a[len(prefix):]
			}
		}
		return ""
	}
	o := Options{
		UserData:     value("user-data"),
		Worktrees:    value("worktrees"),
		Resources:    value("resources"),
		AppResources: value("app-resources"),
	}
	o.ExitWith, _ = strconv.Atoi(value("exit-with"))
	for _, a := range argv {
		if a == "--bridge" {
			o.Bridge = true
		}
	}
	return o
}

// Calls a window makes to show itself, answered before the user's environment
// is read and what ran before is resumed.
var answeredWhileStarting = map[string]bool{"get-projects": true, "task:get-all": true, "settings:get-global": true}

// Calls a window makes to bring its terminals back, answered once they are, before chats resume.
var answeredOnceTerminalsAreBack = map[string]bool{
	"pty:get-active-sessions": true, "pty:reconnect": true, "pty:resize": true, "pty:write": true,
	"pty:kill": true, "pty:set-label": true, "card:states": true,
}

func Configure(o Options) {
	if o.UserData != "" {
		paths.SetUserData(o.UserData)
	}
	if o.Worktrees != "" {
		paths.SetWorktrees(o.Worktrees)
	}
	paths.SetResources(findResources(o.Resources))
}

// findResources is --resources, else a resources/ with bin/ouijit-holder beside or above the executable.
func findResources(given string) string {
	if given != "" {
		return given
	}
	if env := os.Getenv("OUID_RESOURCES"); env != "" {
		return env
	}
	exe, err := os.Executable()
	if err != nil {
		return ""
	}
	exe, _ = filepath.EvalSymlinks(exe)
	for dir := filepath.Dir(exe); ; dir = filepath.Dir(dir) {
		for _, candidate := range []string{filepath.Join(dir, "resources"), dir} {
			if _, err := os.Stat(filepath.Join(candidate, "bin", "ouijit-holder")); err == nil {
				return candidate
			}
		}
		if parent := filepath.Dir(dir); parent == dir {
			return ""
		}
	}
}

// Running is whether an ouid already answers on socketPath.
func Running(socketPath string) bool {
	conn, err := net.DialTimeout("unix", socketPath, 3*time.Second)
	if err != nil {
		return false
	}
	defer conn.Close()
	_ = conn.SetReadDeadline(time.Now().Add(3 * time.Second))
	buf := make([]byte, 1)
	_, err = conn.Read(buf)
	return err == nil
}

// claimServing: of two ouids started at once, the one that links the pid file serves.
func claimServing(socketPath string) bool {
	file := servingFile()
	deadline := time.Now().Add(10 * time.Second)
	for {
		if linkPid(file) {
			return true
		}
		holder := readPid(file)
		info, _ := os.Stat(file)
		young := info != nil && time.Since(info.ModTime()) < 30*time.Second
		if holder != 0 && holder != os.Getpid() && alive(holder) {
			if Running(socketPath) {
				return false
			}
			if young && time.Now().After(deadline) {
				return false
			}
			if !young {
				_ = os.Remove(file)
			}
		} else {
			_ = os.Remove(file)
		}
		time.Sleep(100 * time.Millisecond)
	}
}

func linkPid(file string) bool {
	written := fmt.Sprintf("%s.%d", file, os.Getpid())
	_ = os.WriteFile(written, []byte(strconv.Itoa(os.Getpid())), 0o600)
	defer os.Remove(written)
	return os.Link(written, file) == nil
}

func readPid(file string) int {
	b, err := os.ReadFile(file)
	if err != nil {
		return 0
	}
	n, _ := strconv.Atoi(strings.TrimSpace(string(b)))
	return n
}

func alive(pid int) bool {
	return syscall.Kill(pid, 0) == nil || errors.Is(syscall.Kill(pid, 0), syscall.EPERM)
}

var (
	idOnce sync.Once
	ouidID string
)

// ID is which ouid this is: the same across restarts, new on a rebuilt or cloned machine.
func ID() string {
	idOnce.Do(func() {
		file := filepath.Join(paths.OuidDir(), "identity.json")
		machine := machineID()
		var kept struct {
			ID      string `json:"id"`
			Machine string `json:"machine"`
		}
		if b, err := os.ReadFile(file); err == nil && json.Unmarshal(b, &kept) == nil && kept.ID != "" &&
			(kept.Machine == machine || machine == "") {
			ouidID = kept.ID
			return
		}
		b := make([]byte, 16)
		_, _ = rand.Read(b)
		ouidID = hex.EncodeToString(b)
		out, _ := json.Marshal(map[string]string{"id": ouidID, "machine": machine})
		_ = os.WriteFile(file, out, 0o600)
	})
	return ouidID
}

var platformUUID = regexp.MustCompile(`"IOPlatformUUID" = "([^"]+)"`)

func machineID() string {
	if runtime.GOOS == "darwin" {
		out, err := exec.Command("ioreg", "-rd1", "-c", "IOPlatformExpertDevice").Output()
		if err != nil {
			return ""
		}
		if m := platformUUID.FindSubmatch(out); m != nil {
			return string(m[1])
		}
		return ""
	}
	b, err := os.ReadFile("/etc/machine-id")
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(b))
}

func stateFile() string { return filepath.Join(paths.OuidDir(), "state.json") }

func previousAPIPort() int {
	var state struct {
		APIPort int `json:"apiPort"`
	}
	if b, err := os.ReadFile(stateFile()); err == nil {
		_ = json.Unmarshal(b, &state)
	}
	return state.APIPort
}

func rememberAPIPort(port int) {
	b, _ := json.Marshal(map[string]int{"apiPort": port})
	_ = os.WriteFile(stateFile(), b, 0o600)
}

var (
	// Routes lets machines send a remote project's calls to its own ouid.
	Routes server.Options
	// BeforeListen runs after the database opens and before the socket is up.
	BeforeListen []func()
)

var (
	stopMu     sync.Mutex
	stopping   bool
	exitReason = "unknown: nothing in ouid asked to exit"
	listener   net.Listener
	socketPath string
	exitWith   int
)

// Stopping is true from the moment ouid begins to go: calls after it go
// unanswered, so a client retries them on the next ouid.
func Stopping() bool {
	stopMu.Lock()
	defer stopMu.Unlock()
	return stopping
}

// StopFor stops ouid at once: terminals keep running in their holders unless
// how is Shutdown. A Restart waits for chat turns to end first, and does not
// go if that wait is cancelled.
func StopFor(how How, reason string) {
	drained := func() bool { return true }
	if how == Restart {
		drained = beginDrain()
	}
	go func() {
		if !drained() {
			return
		}
		if beginStop(reason) {
			finishStop(how)
		}
	}()
}

// StopForUpdate waits for chat turns to end, then goes just after the caller
// hears so, not to be started again. False if the wait was cancelled.
func StopForUpdate() bool {
	if !Drain() {
		return false
	}
	if beginStop("asked to update") {
		go func() {
			time.Sleep(20 * time.Millisecond)
			finishStop(Stop)
		}()
	}
	return true
}

func beginStop(reason string) bool {
	stopMu.Lock()
	defer stopMu.Unlock()
	if stopping {
		return false
	}
	stopping = true
	exitReason = reason
	return true
}

func finishStop(how How) {
	code := 0
	if how == Restart {
		code = RestartExit
	}
	log.Info("stopping", "code", code, "reason", exitReason)
	if listener != nil {
		listener.Close()
	}
	_ = os.Remove(socketPath)
	runStopHooks(how)
	store.Close()
	server.Flush(time.Second)
	log.Info("exited", "code", code, "reason", exitReason)
	releaseServing()
	os.Exit(code)
}

func servingFile() string { return filepath.Join(paths.OuidDir(), "serving.pid") }

func releaseServing() {
	if readPid(servingFile()) == os.Getpid() {
		_ = os.Remove(servingFile())
	}
}

func Run(o Options) error {
	Configure(o)
	E2E = os.Getenv("OUIJIT_E2E") == "1"
	exitWith = o.ExitWith
	socketPath = paths.SocketPath()
	logx.SetFile(filepath.Join(paths.OuidDir(), "ouid.log"))
	if Running(socketPath) || !claimServing(socketPath) {
		log.Info("another ouid is already serving; leaving it be", "socketPath", socketPath)
		return nil
	}
	defer releaseServing()
	_ = os.Remove(socketPath)
	began := time.Now()
	log.Info("starting", "version", Version, "pid", os.Getpid(), "userData", paths.UserData())

	go loadUserEnv()
	if _, err := store.Open(paths.DB()); err != nil {
		return fmt.Errorf("database: %w", err)
	}
	if E2E {
		_ = store.SetGlobalSetting("hasSeenWelcome", "1")
		registerE2E()
	} else {
		enableChatOnFirstLaunch()
	}
	if err := api.Listen(previousAPIPort()); err != nil {
		return fmt.Errorf("api: %w", err)
	}
	rememberAPIPort(api.Port())
	for _, f := range BeforeListen {
		f()
	}

	go recoverSessions(began)

	opts := Routes
	opts.Version = Version
	opts.Draining = Draining
	opts.Closing = Stopping
	opts.Gate = func(channel string) {
		switch {
		case answeredWhileStarting[channel]:
		case answeredOnceTerminalsAreBack[channel]:
			TerminalsBack.Wait()
		default:
			Recovered.Wait()
		}
	}
	ln, err := server.Listen(socketPath, opts, ID())
	if err != nil {
		return fmt.Errorf("socket: %w", err)
	}
	listener = ln

	if o.ExitWith > 0 {
		go exitWithParent(o.ExitWith)
	}
	signals := make(chan os.Signal, 1)
	signal.Notify(signals, syscall.SIGTERM, syscall.SIGINT, syscall.SIGHUP)
	signal.Ignore(syscall.SIGPIPE)
	go func() {
		sig := <-signals
		StopFor(signalled(), "received "+sig.String())
	}()
	select {}
}

// signalled is how a signal stops ouid: a test runner or capture app it lives with takes its terminals with it.
func signalled() How {
	if exitWith > 0 {
		return Shutdown
	}
	return Stop
}

// StopAsSignalled stops as a signal does, for a reason the log records.
func StopAsSignalled(reason string) { StopFor(signalled(), reason) }

func exitWithParent(parent int) {
	for range time.Tick(500 * time.Millisecond) {
		if syscall.Kill(parent, 0) != nil {
			StopFor(Shutdown, fmt.Sprintf("the process it lives with, %d, is gone", parent))
			return
		}
	}
}

// recoverSessions brings back what ran before: terminals first, without waiting on
// the login shell; then, once its environment is read, what AfterTerminals added.
func recoverSessions(began time.Time) {
	hooksMu.Lock()
	first := append([]func(){}, recovers...)
	hooksMu.Unlock()
	runAll(first)
	TerminalsBack.Reach()
	EnvLoaded.Wait()
	hooksMu.Lock()
	then := append([]func(){}, resumes...)
	hooksMu.Unlock()
	runAll(then)
	Recovered.Reach()
	api.Ready()
	log.Info("started", "ms", time.Since(began).Milliseconds())
}

func runAll(list []func()) {
	var wg sync.WaitGroup
	for _, f := range list {
		wg.Add(1)
		go func() {
			defer wg.Done()
			defer func() {
				if p := recover(); p != nil {
					log.Error("recovery failed", "error", fmt.Sprint(p))
				}
			}()
			f()
		}()
	}
	wg.Wait()
}

func enableChatOnFirstLaunch() {
	if _, ok := store.GlobalSetting("chat:enabled"); ok {
		return
	}
	var projects int
	if err := store.DB().QueryRow(`SELECT count(*) FROM projects`).Scan(&projects); err != nil || projects > 0 {
		return
	}
	_ = store.SetGlobalSetting("chat:enabled", "1")
	log.Info("first launch; Chat on")
}

func registerE2E() {
	ipc.Handle("e2e:api", func(ipc.Args) (any, error) {
		return map[string]any{"url": fmt.Sprintf("http://127.0.0.1:%d", api.Port()), "token": auth.Issue("e2e-driver", auth.Host)}, nil
	})
	ipc.Handle("e2e:token-for", func(a ipc.Args) (any, error) {
		id := a.String(0)
		if a.Bool(1) {
			return auth.Issue(id, auth.Host), nil
		}
		return auth.IssueCommand(id, nil), nil
	})
	ipc.Handle("ouid:shutdown", func(ipc.Args) (any, error) {
		StopFor(Shutdown, "asked to shutdown")
		return nil, nil
	})
}
