package machines

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"sync"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
	"github.com/ouijit/ouijit/ouid-go/internal/logx"
	"github.com/ouijit/ouijit/ouid-go/internal/wire"
)

var log = logx.Scope("ouid:machines")

type addError struct {
	Reason string `json:"reason"`
	Hint   string `json:"hint"`
	Login  bool   `json:"login"`
}

type adding struct {
	Step    string       `json:"step"`
	Error   *addError    `json:"error,omitempty"`
	Consent []consentRow `json:"consent,omitempty"`
}

type agentFound struct {
	Agent     string `json:"agent"`
	Version   string `json:"version,omitempty"`
	Installed bool   `json:"installed"`
	LoggedIn  *bool  `json:"loggedIn,omitempty"`
}

type update struct {
	From string `json:"from"`
	To   string `json:"to"`
}

// machine is another computer this ouid reaches, connected or not. Its fields are guarded by mu.
type machine struct {
	host          string
	status        string
	detail        string
	conn          *conn
	child         *exec.Cmd
	roots         []string
	ids           map[string]bool
	failures      int
	loginFailures int
	timer         *time.Timer
	retryAt       int64
	dialing       chan struct{}
	version       string
	installs      string
	update        *update
	linger        string
	noSandbox     string
	// updating: asked to restart onto what was installed, and not yet back.
	updating   bool
	lingerStop chan struct{}
	adding     *adding
	addingName string
	procs      map[*exec.Cmd]bool
	// answering is a fingerprint of the ouid answering, when it is not the one trusted.
	answering     string
	agents        []agentFound
	lingerChecked int64
	home          string
	system        string
	sandbox       string
	newsFrom      string
	newsSeen      map[float64]bool
	newsOrder     []float64
}

var (
	mu       sync.Mutex
	machines = map[string]*machine{}
)

const (
	retryFirst   = 250 * time.Millisecond
	retryMax     = 30 * time.Second
	lingerCheck  = time.Minute
	loginWait    = 10 * time.Minute
	maxSeenNews  = 500
	helloTimeout = 30 * time.Second
)

// A login does not come back by itself; asking ssh again sooner only adds to the server's failed attempts.
var loginRetry = []time.Duration{2 * time.Minute, 5 * time.Minute, 10 * time.Minute}

func newMachine(host string) *machine {
	return &machine{host: host, status: "idle", ids: map[string]bool{}, procs: map[*exec.Cmd]bool{}}
}

func (m *machine) set(f func()) {
	mu.Lock()
	f()
	mu.Unlock()
}

func (m *machine) track(cmd *exec.Cmd) { m.set(func() { m.procs[cmd] = true }) }

func (m *machine) untrack(cmd *exec.Cmd) { m.set(func() { delete(m.procs, cmd) }) }

// current is whether m is still the machine kept under its host: not cancelled, removed or turned off while a step ran.
func (m *machine) current() bool {
	mu.Lock()
	defer mu.Unlock()
	return machines[m.host] == m
}

func (m *machine) connection() *conn {
	mu.Lock()
	defer mu.Unlock()
	return m.conn
}

func fingerprint(id string) string {
	sum := sha256.Sum256([]byte(id))
	h := hex.EncodeToString(sum[:])
	return h[:4] + "·" + h[4:8]
}

func learnIDs(m *machine, raw json.RawMessage) {
	v, ok := decode(raw)
	if !ok {
		return
	}
	var visit func(any)
	visit = func(item any) {
		switch t := item.(type) {
		case []any:
			for _, x := range t {
				visit(x)
			}
		case map[string]any:
			for _, key := range []string{"ptyId", "sessionId", "id"} {
				if id, ok := t[key].(string); ok {
					m.ids[id] = true
				}
			}
			if info, ok := t["info"]; ok && info != nil {
				visit(info)
			}
		}
	}
	mu.Lock()
	visit(v)
	mu.Unlock()
}

// dial connects, unless a dial is under way, and returns once it is done.
// Only consent, the user's own click, installs or updates.
func (m *machine) dial(consent bool) {
	mu.Lock()
	if m.conn != nil {
		mu.Unlock()
		return
	}
	if d := m.dialing; d != nil {
		mu.Unlock()
		<-d
		return
	}
	d := make(chan struct{})
	m.dialing = d
	mu.Unlock()
	if err := m.open(consent); err != nil {
		m.failed(err)
	}
	mu.Lock()
	m.dialing = nil
	mu.Unlock()
	close(d)
}

func (m *machine) waitDialing() {
	mu.Lock()
	d := m.dialing
	mu.Unlock()
	if d != nil {
		<-d
	}
}

func (m *machine) open(consent bool) error {
	m.set(func() {
		m.stopTimer()
		if !m.updating {
			m.status = "connecting"
			m.detail = ""
		}
		if m.adding != nil {
			m.adding = &adding{Step: "connecting"}
		}
	})
	announce()
	f, err := probe(m.host, m)
	if err != nil {
		return err
	}
	if !m.current() {
		return nil
	}
	t := parseTarget(f["system"], f["libc"])
	unsupported := ""
	if t == nil {
		what := f["system"]
		if what == "" {
			what = "An unknown system"
		}
		unsupported = what + " is not one Ouijit runs on"
	} else if f["glibc"] != "" && compareVersions(f["glibc"], glibcFloor) < 0 {
		unsupported = fmt.Sprintf("It has glibc %s; Ouijit needs %s or newer", f["glibc"], glibcFloor)
	}
	m.set(func() {
		m.system = systemOf(f)
		m.sandbox = semverIn.FindString(f["nono"])
		if unsupported != "" {
			m.status = "unsupported"
			m.detail = unsupported
		} else {
			m.noSandbox = f["noSandbox"]
		}
	})
	if unsupported != "" {
		announce()
		return nil
	}
	ours := ""
	if p := currentPayload(); p != nil {
		ours = p.version
	}
	mu.Lock()
	beingAdded := m.adding != nil
	mu.Unlock()
	// Being added, one that cannot be talked to until it is updated is offered as an install would be.
	olderProtocol := beingAdded && ours != "" && f["version"] != "" && f["generation"] != "" &&
		f["generation"] != fmt.Sprint(wire.Generation) && compareVersions(f["version"], ours) < 0
	if f["version"] == "" || (olderProtocol && !consent) {
		if !consent {
			rows := consentRows(f, *t)
			m.set(func() {
				m.status = "needs_install"
				m.installs = installsText(f)
				if m.adding != nil {
					m.adding = &adding{Step: "connecting", Consent: rows}
				}
			})
			announce()
			return nil
		}
		if err := install(m, f, *t, false); err != nil {
			return err
		}
	} else if consent && ours != "" && compareVersions(f["version"], ours) <= 0 {
		// Never over a newer one: another computer put it there, and still talks to it.
		if err := install(m, f, *t, false); err != nil {
			return err
		}
	}
	if !m.current() {
		return nil
	}
	m.set(func() {
		m.installs = ""
		if m.adding != nil {
			m.adding = &adding{Step: "starting"}
		}
	})
	announce()
	return m.connect(ours, consent)
}

func (m *machine) connect(ours string, consent bool) error {
	child := sshCommand(m.host, posix(ownLine+`; exec "$HOME/`+remoteDir+`/ouid" --bridge`), configFor(m.host).ForwardAgent)
	stdin, err := child.StdinPipe()
	if err != nil {
		return err
	}
	stdout, out, err := os.Pipe()
	if err != nil {
		return err
	}
	child.Stdout = out
	stderr := &tail{}
	child.Stderr = stderr
	err = child.Start()
	out.Close()
	if err != nil {
		stdout.Close()
		return err
	}
	exited := make(chan error, 1)
	go func() {
		err := child.Wait()
		exited <- &sshError{stderr: stderr.String(), code: exitCode(err)}
	}()
	m.set(func() { m.child = child })
	type dialed struct {
		c   *conn
		err error
	}
	ready := make(chan dialed, 1)
	// The far end may have to start its ouid first.
	go func() {
		c, err := dialConn(stdout, stdin, helloTimeout)
		ready <- dialed{c, err}
	}()
	var c *conn
	select {
	case d := <-ready:
		if d.err != nil {
			_ = child.Process.Kill()
			select {
			case e := <-exited:
				return e
			case <-time.After(2 * time.Second):
				return d.err
			}
		}
		c = d.c
	case e := <-exited:
		return e
	}
	kill := func() {
		c.close()
		_ = child.Process.Kill()
		m.set(func() { m.child = nil })
	}
	if !m.current() {
		kill()
		return nil
	}
	hello := c.hello
	m.set(func() { m.version = hello.Version })

	order := 0
	if ours != "" {
		order = compareVersions(hello.Version, ours)
	}
	behind := ours != "" && (order < 0 || (order == 0 && hello.Generation != wire.Generation))
	mu.Lock()
	beingAdded := m.adding != nil
	mu.Unlock()
	if consent && behind {
		// What was installed runs once the ouid there restarts, after its chats' turns end.
		_, _ = c.call("ouid:restart")
		m.set(func() { m.updating = true })
	}
	if hello.Generation != wire.Generation {
		kill()
		mu.Lock()
		if m.updating {
			m.status = "installing"
			m.detail = "Restarts once its chats finish"
			m.schedule(2 * time.Second)
			mu.Unlock()
			announce()
			return nil
		}
		m.status = "needs_update"
		m.update = nil
		if order > 0 {
			m.detail = fmt.Sprintf("It runs a newer Ouijit (%s). Update this computer's to use it.", hello.Version)
		} else {
			m.detail = "It speaks another protocol generation"
			if ours != "" {
				m.update = &update{From: hello.Version, To: ours}
			}
		}
		mu.Unlock()
		announce()
		return nil
	}

	pin := configFor(m.host).Pin
	if pin != "" && pin != hello.ID {
		kill()
		m.set(func() {
			m.status = "rebuilt"
			m.detail = "A different Ouijit answers there"
			m.answering = fingerprint(hello.ID)
		})
		announce()
		return nil
	}
	m.set(func() { m.answering = "" })
	if beingAdded {
		mu.Lock()
		name := m.addingName
		m.adding = nil
		m.addingName = ""
		mu.Unlock()
		updateConfig(m.host, func(c *machineConfig) {
			c.Enabled, c.Added, c.Name, c.Pin = true, true, name, hello.ID
		})
	} else if pin == "" {
		updateConfig(m.host, func(c *machineConfig) { c.Pin = hello.ID })
	}

	run := fmt.Sprintf("%s:%d", hello.ID, hello.Pid)
	m.set(func() {
		m.conn = c
		if m.newsFrom != run {
			m.newsFrom, m.newsSeen, m.newsOrder = run, map[float64]bool{}, nil
		}
	})
	c.whenClosed(func() { m.lost(c) })
	c.setPush(func(channel string, args []json.RawMessage) { m.heard(channel, args) })

	rootsRaw, err := c.call("ouid:roots")
	if err != nil {
		return err
	}
	var roots []string
	_ = json.Unmarshal(rootsRaw, &roots)
	m.set(func() {
		m.roots = roots
		m.home = ""
		if len(roots) > 0 {
			m.home = remotePath(m.host, roots[0])
		}
	})
	for _, channel := range []string{"pty:get-active-sessions", "chat:list-live"} {
		if c.has(channel) {
			if raw, err := c.call(channel); err == nil {
				learnIDs(m, raw)
			}
		}
	}
	if raw, err := c.call("get-projects"); err == nil {
		rememberProjects(m, toLocal(m.host, roots, raw))
	}
	if c.has("chat:news-since") {
		if raw, err := c.call("chat:news-since", 0); err == nil {
			var all []json.RawMessage
			_ = json.Unmarshal(raw, &all)
			for _, news := range all {
				m.hearNews(news)
			}
		}
	}
	if c.has("ouid:start-at-boot") {
		if _, err := c.call("ouid:start-at-boot", configFor(m.host).StartAtBoot); err != nil {
			log.Warn("start at boot failed", "host", m.host, "error", err.Error())
		}
	}
	if c.has("ouid:linger") {
		m.checkLinger()
		stop := make(chan struct{})
		m.set(func() { m.lingerStop = stop })
		go func() {
			ticker := time.NewTicker(lingerCheck)
			defer ticker.Stop()
			for {
				select {
				case <-stop:
					return
				case <-ticker.C:
					m.checkLinger()
				}
			}
		}()
	}
	mu.Lock()
	system, sandbox := m.system, m.sandbox
	mu.Unlock()
	updateConfig(m.host, func(c *machineConfig) {
		c.LastSeen, c.System, c.Sandbox = time.Now().UnixMilli(), system, sandbox
	})
	m.set(func() {
		m.status = "connected"
		m.updating = m.updating && hello.Version != ours
		m.detail = ""
		if m.updating {
			m.detail = "Updates once its chats finish"
		}
		m.failures, m.loginFailures = 0, 0
		m.update = nil
		if ours != "" && !m.updating && compareVersions(hello.Version, ours) < 0 {
			m.update = &update{From: hello.Version, To: ours}
		}
	})
	log.Info("connected", "host", m.host, "pid", hello.Pid, "version", hello.Version)
	announce()
	linked(m, c)
	if c.has("chat:probe") {
		go m.probeAgents()
	}
	return nil
}

// lost: a line that drops is dialed again at once, since what dropped it is usually already gone.
func (m *machine) lost(c *conn) {
	mu.Lock()
	if m.conn != c {
		mu.Unlock()
		return
	}
	m.conn = nil
	if m.child != nil && m.child.Process != nil {
		_ = m.child.Process.Kill()
	}
	m.child = nil
	if m.lingerStop != nil {
		close(m.lingerStop)
		m.lingerStop = nil
	}
	isCurrent := machines[m.host] == m
	if isCurrent {
		m.status = "connecting"
	}
	mu.Unlock()
	unlinked(m.host)
	if !isCurrent {
		return
	}
	updateConfig(m.host, func(c *machineConfig) { c.LastSeen = time.Now().UnixMilli() })
	announce()
	go m.dial(false)
}

func (m *machine) checkLinger() {
	c := m.connection()
	if c == nil {
		return
	}
	raw, err := c.call("ouid:linger")
	if err != nil {
		return
	}
	var answer struct {
		Keeps   bool   `json:"keeps"`
		Command string `json:"command"`
	}
	if json.Unmarshal(raw, &answer) != nil {
		return
	}
	linger := ""
	if !answer.Keeps {
		linger = answer.Command
	}
	mu.Lock()
	m.lingerChecked = time.Now().UnixMilli()
	changed := linger != m.linger
	m.linger = linger
	mu.Unlock()
	if changed {
		announce()
	}
}

var probedAgents = []string{"claude", "codex", "pi", "opencode"}

func (m *machine) probeAgents() {
	c := m.connection()
	if c == nil {
		return
	}
	found := make([]agentFound, len(probedAgents))
	var wg sync.WaitGroup
	for i, agent := range probedAgents {
		wg.Add(1)
		go func() {
			defer wg.Done()
			found[i] = agentFound{Agent: agent}
			raw, err := c.call("chat:probe", agent, wire.Undefined{}, true)
			if err != nil {
				return
			}
			var got struct {
				Installed bool   `json:"installed"`
				Version   string `json:"version"`
				LoggedIn  *bool  `json:"loggedIn"`
			}
			if json.Unmarshal(raw, &got) == nil {
				found[i] = agentFound{Agent: agent, Installed: got.Installed, Version: got.Version, LoggedIn: got.LoggedIn}
			}
		}()
	}
	wg.Wait()
	m.set(func() { m.agents = found })
	announce()
}

// RefreshAgents asks each connected machine again: an agent signed in to or out of there is only seen that way.
func refreshAgents() {
	var wg sync.WaitGroup
	for _, m := range all() {
		if m.connection() != nil {
			wg.Add(1)
			go func() {
				defer wg.Done()
				m.probeAgents()
			}()
		}
	}
	wg.Wait()
}

func rememberProjects(m *machine, projects json.RawMessage) {
	var list []json.RawMessage
	if json.Unmarshal(projects, &list) != nil {
		return
	}
	if string(configFor(m.host).Projects) == string(projects) {
		return
	}
	updateConfig(m.host, func(c *machineConfig) { c.Projects = projects })
}

func (m *machine) failed(err error) {
	mu.Lock()
	if m.conn != nil {
		c := m.conn
		m.conn = nil
		mu.Unlock()
		c.close()
		mu.Lock()
	}
	if m.child != nil && m.child.Process != nil {
		_ = m.child.Process.Kill()
	}
	m.child = nil
	stderr := ""
	var sshErr *sshError
	if errors.As(err, &sshErr) {
		stderr = sshErr.stderr
	}
	detail := err.Error()
	isCurrent := machines[m.host] == m
	if m.adding != nil {
		if !isCurrent {
			mu.Unlock()
			return
		}
		e := addErrorFor(m.host, stderr, detail)
		if m.status == "unsupported" {
			reason := m.detail
			if reason == "" {
				reason = detail
			}
			e = &addError{Reason: reason, Hint: "Nothing was saved.", Login: false}
		}
		m.adding = &adding{Step: m.adding.Step, Error: e}
		mu.Unlock()
		log.Warn("could not add", "host", m.host, "detail", detail)
		announce()
		return
	}
	if m.status == "unsupported" || !isCurrent {
		mu.Unlock()
		announce()
		return
	}
	if needsLogin(stderr) {
		m.status = "needs_login"
		m.detail = loginWhy(stderr)
		m.schedule(loginRetry[min(m.loginFailures, len(loginRetry)-1)])
		m.loginFailures++
	} else {
		m.status = "unreachable"
		m.detail = detail
		delay := retryFirst << min(m.failures, 10)
		m.schedule(min(delay, retryMax))
		m.failures++
	}
	status := m.status
	mu.Unlock()
	log.Warn("could not connect", "host", m.host, "status", status, "detail", detail)
	announce()
}

// addErrorFor says why a machine being added could not be reached, so the user can act on it.
func addErrorFor(host, stderr, detail string) *addError {
	if needsLogin(stderr) {
		hint := "Log in once in Terminal, then try again. Nothing was saved."
		if matches("identification has changed", stderr) {
			hint = "If it was rebuilt, remove its old key as ssh says in Terminal, then try again. Nothing was saved."
		}
		return &addError{Reason: "Needs login: " + loginWhy(stderr) + ".", Hint: hint, Login: true}
	}
	if len(detail) == 0 || detail[len(detail)-1] != '.' {
		detail += "."
	}
	return &addError{Reason: fmt.Sprintf("Can't reach %s: %s", host, detail), Hint: "Check the host, then try again. Nothing was saved.", Login: false}
}

// settleAdding: a machine being added that stopped short of running says why, and nothing about it is kept.
func (m *machine) settleAdding() {
	mu.Lock()
	a := m.adding
	if a == nil || a.Consent != nil || a.Error != nil || machines[m.host] != m ||
		(m.status != "unsupported" && m.status != "needs_update") {
		mu.Unlock()
		return
	}
	reason := m.detail
	if reason == "" {
		reason = "Ouijit cannot run there."
	}
	m.adding = &adding{Step: a.Step, Error: &addError{Reason: reason, Hint: "Nothing was saved.", Login: false}}
	mu.Unlock()
	announce()
}

// schedule dials again later, in the background, which never installs. Called with mu held.
func (m *machine) schedule(delay time.Duration) {
	m.stopTimer()
	m.retryAt = time.Now().Add(delay).UnixMilli()
	var t *time.Timer
	t = time.AfterFunc(delay, func() {
		mu.Lock()
		if m.timer != t {
			mu.Unlock()
			return
		}
		m.timer = nil
		mu.Unlock()
		m.dial(false)
	})
	m.timer = t
}

// stopTimer is called with mu held.
func (m *machine) stopTimer() {
	if m.timer != nil {
		m.timer.Stop()
	}
	m.timer = nil
	m.retryAt = 0
}

// dialNow dials as if it had never failed: the user asked, logged in, or the computer just woke.
func (m *machine) dialNow(consent bool) {
	m.set(func() {
		m.failures, m.loginFailures = 0, 0
		m.stopTimer()
	})
	m.dial(consent)
}

var (
	loginMu      sync.Mutex
	loginWatches = map[string]bool{}
)

// watchLogin uses the login's shared connection once it is up, rather than wait out the backoff.
func watchLogin(host string) {
	loginMu.Lock()
	if loginWatches[host] {
		loginMu.Unlock()
		return
	}
	loginWatches[host] = true
	loginMu.Unlock()
	go func() {
		defer func() {
			loginMu.Lock()
			delete(loginWatches, host)
			loginMu.Unlock()
		}()
		deadline := time.Now().Add(loginWait)
		for {
			time.Sleep(time.Second)
			mu.Lock()
			m := machines[host]
			mu.Unlock()
			up := exists(controlPath(host))
			if !up && time.Now().Before(deadline) && m != nil {
				continue
			}
			if up && m != nil && m.connection() == nil {
				m.dialNow(false)
				m.settleAdding()
			} else if up && m != nil {
				m.probeAgents()
			}
			return
		}
	}()
}

var wakeOnce sync.Once

// watchForWake: a timer that fires far later than set means the computer slept; whatever was waiting to redial goes now.
func watchForWake() {
	wakeOnce.Do(func() {
		go func() {
			last := time.Now()
			for range time.Tick(5 * time.Second) {
				now := time.Now()
				if now.Sub(last) > 30*time.Second {
					for _, m := range all() {
						mu.Lock()
						waiting := m.timer != nil
						mu.Unlock()
						if waiting {
							go m.dialNow(false)
						}
					}
				}
				last = now
			}
		}()
	})
}

func all() []*machine {
	mu.Lock()
	defer mu.Unlock()
	out := make([]*machine, 0, len(machines))
	for _, m := range machines {
		out = append(out, m)
	}
	return out
}

func drop(m *machine) {
	mu.Lock()
	if machines[m.host] == m {
		delete(machines, m.host)
	}
	m.stopTimer()
	if m.lingerStop != nil {
		close(m.lingerStop)
		m.lingerStop = nil
	}
	c := m.conn
	child := m.child
	procs := make([]*exec.Cmd, 0, len(m.procs))
	for p := range m.procs {
		procs = append(procs, p)
	}
	mu.Unlock()
	if c != nil {
		c.close()
	}
	for _, p := range append(procs, child) {
		if p != nil && p.Process != nil {
			_ = p.Process.Kill()
		}
	}
}

func announce() { ipc.Push("machines:changed", machineList()) }

// tail keeps the last of what ssh says on stderr.
type tail struct {
	mu  sync.Mutex
	buf []byte
}

func (t *tail) Write(p []byte) (int, error) {
	t.mu.Lock()
	t.buf = append(t.buf, p...)
	if len(t.buf) > 2000 {
		t.buf = t.buf[len(t.buf)-2000:]
	}
	t.mu.Unlock()
	return len(p), nil
}

func (t *tail) String() string {
	t.mu.Lock()
	defer t.mu.Unlock()
	return string(t.buf)
}
