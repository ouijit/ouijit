package machines

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
)

type identity struct {
	Was string `json:"was"`
	Now string `json:"now"`
}

// info is a machine as Settings → Machines and `ouijit machine list` show it.
type info struct {
	Host          string       `json:"host"`
	Enabled       bool         `json:"enabled"`
	Added         bool         `json:"added"`
	Status        *string      `json:"status"`
	Detail        string       `json:"detail,omitempty"`
	Version       string       `json:"version,omitempty"`
	Installs      string       `json:"installs,omitempty"`
	Update        *update      `json:"update,omitempty"`
	Linger        string       `json:"linger,omitempty"`
	NoSandbox     string       `json:"noSandbox,omitempty"`
	ForwardAgent  bool         `json:"forwardAgent"`
	StartAtBoot   bool         `json:"startAtBoot"`
	Name          string       `json:"name"`
	Target        string       `json:"target"`
	Projects      int          `json:"projects"`
	LastSeen      int64        `json:"lastSeen,omitempty"`
	RetryAt       int64        `json:"retryAt,omitempty"`
	Adding        *adding      `json:"adding,omitempty"`
	System        string       `json:"system,omitempty"`
	Sandbox       string       `json:"sandbox,omitempty"`
	Identity      *identity    `json:"identity,omitempty"`
	Agents        []agentFound `json:"agents,omitempty"`
	LingerChecked int64        `json:"lingerChecked,omitempty"`
	UpdatingTo    string       `json:"updatingTo,omitempty"`
	Home          string       `json:"home,omitempty"`
}

func machineList() []info {
	blocks := sshBlocks(sshConfigFile())
	var hosts []string
	seen := map[string]bool{}
	for _, h := range configHosts() {
		if c := configFor(h); c.Added || c.Enabled {
			hosts = append(hosts, h)
			seen[h] = true
		}
	}
	mu.Lock()
	defer mu.Unlock()
	for h, m := range machines {
		if m.adding != nil && !seen[h] {
			hosts = append(hosts, h)
			seen[h] = true
		}
	}
	p := currentPayload()
	out := []info{}
	for _, host := range hosts {
		c := configFor(host)
		var projects []json.RawMessage
		_ = json.Unmarshal(c.Projects, &projects)
		i := info{
			Host: host, Enabled: c.Enabled, Added: c.Added, ForwardAgent: c.ForwardAgent, StartAtBoot: c.StartAtBoot,
			Name: c.Name, Target: targetOf(host, blocks), Projects: len(projects), LastSeen: c.LastSeen,
			System: c.System, Sandbox: c.Sandbox,
		}
		if m := machines[host]; m != nil {
			status := m.status
			i.Status = &status
			i.Detail, i.Version, i.Installs, i.Update = m.detail, m.version, m.installs, m.update
			i.Linger, i.NoSandbox, i.Adding, i.Agents = m.linger, m.noSandbox, m.adding, m.agents
			i.LingerChecked, i.Home = m.lingerChecked, m.home
			if i.Name == "" {
				i.Name = m.addingName
			}
			if m.timer != nil {
				i.RetryAt = m.retryAt
			}
			if m.system != "" {
				i.System = m.system
			}
			if m.sandbox != "" {
				i.Sandbox = m.sandbox
			}
			if m.noSandbox != "" {
				i.Sandbox = ""
			}
			if m.answering != "" && c.Pin != "" {
				i.Identity = &identity{Was: fingerprint(c.Pin), Now: m.answering}
			}
			if m.updating && p != nil {
				i.UpdatingTo = release(p.version)
			}
		}
		if i.Name == "" {
			i.Name = host
		}
		out = append(out, i)
	}
	return out
}

// syncMachines tracks the machines the settings turn on, dialing each, and lets go of the rest.
func syncMachines() {
	loadConfigs()
	for _, m := range all() {
		mu.Lock()
		beingAdded := m.adding != nil
		mu.Unlock()
		if !configFor(m.host).Enabled && !beingAdded {
			drop(m)
		}
	}
	for _, host := range configHosts() {
		if !configFor(host).Enabled {
			continue
		}
		mu.Lock()
		_, known := machines[host]
		var m *machine
		if !known {
			m = newMachine(host)
			machines[host] = m
		}
		mu.Unlock()
		if m != nil {
			go m.dial(false)
		}
	}
	watchForWake()
	announce()
}

func stopMachines() {
	for _, m := range all() {
		drop(m)
	}
}

func enabledMachine(host string) (*machine, error) {
	mu.Lock()
	defer mu.Unlock()
	if m := machines[host]; m != nil {
		return m, nil
	}
	return nil, fmt.Errorf("%s is not turned on", host)
}

func setEnabled(host string, enabled bool) []info {
	updateConfig(host, func(c *machineConfig) { c.Enabled = enabled })
	syncMachines()
	return machineList()
}

// addMachine connects to a host and, once the user agrees, installs and starts Ouijit there. Nothing is saved until its ouid answers.
func addMachine(text, name string) ([]info, error) {
	host := parseMachineTarget(text)
	if host == "" {
		return nil, errors.New("Enter a host, like gpu-server or user@host:2222")
	}
	if c := configFor(host); c.Added || c.Enabled {
		return nil, fmt.Errorf("%s is already added", host)
	}
	mu.Lock()
	existing := machines[host]
	mu.Unlock()
	if existing != nil {
		drop(existing)
	}
	m := newMachine(host)
	m.adding = &adding{Step: "connecting"}
	m.addingName = strings.TrimSpace(name)
	mu.Lock()
	machines[host] = m
	mu.Unlock()
	go func() {
		m.dial(false)
		m.settleAdding()
	}()
	return machineList(), nil
}

func cancelAdd(host string) []info {
	mu.Lock()
	m := machines[host]
	beingAdded := m != nil && m.adding != nil
	mu.Unlock()
	if beingAdded {
		drop(m)
	}
	announce()
	return machineList()
}

type removal struct {
	Removed     bool   `json:"removed"`
	Uninstalled bool   `json:"uninstalled"`
	Machines    []info `json:"machines"`
}

const uninstallScript = `for i in 1 2 3 4 5 6 7 8 9 10; do pgrep -f "$HOME/` + remoteDir + `/[o]uid" >/dev/null 2>&1 || break; sleep 0.5; done
pkill -f "$HOME/` + remoteDir + `/[o]uid" 2>/dev/null
pkill -f "$HOME/` + remoteDir + `/bin/[o]uijit-holder" 2>/dev/null
if [ -f "$HOME/.config/systemd/user/` + ouidUnit + `" ]; then
  systemctl --user disable ` + ouidUnit + ` >/dev/null 2>&1
  rm -f "$HOME/.config/systemd/user/` + ouidUnit + `"
  systemctl --user daemon-reload >/dev/null 2>&1
fi
rm -f "$HOME/Library/LaunchAgents/` + agentLabel + `.plist"
rm -rf "$HOME/.ouijit"`

// removeMachine connects, ends the machine's sessions and deletes what Ouijit
// put there, all of it under ~/.ouijit, then forgets it. One that can't be
// reached is left as it is, unless forget says to forget it here anyway.
func removeMachine(host string, forget bool) removal {
	c := configFor(host)
	mu.Lock()
	known := machines[host]
	mu.Unlock()
	if !c.Added && !c.Enabled {
		if known != nil {
			drop(known)
		}
		announce()
		return removal{Removed: true, Machines: machineList()}
	}
	m := known
	if m == nil {
		m = newMachine(host)
		mu.Lock()
		machines[host] = m
		mu.Unlock()
	}
	if m.connection() == nil {
		m.dialNow(false)
	}
	conn := m.connection()
	reachable := conn != nil
	if !reachable {
		_, err := sshRun(host, "true", nil, nil)
		reachable = err == nil
	}
	if !reachable && !forget {
		if known == nil {
			drop(m)
		}
		return removal{Machines: machineList()}
	}
	if conn != nil {
		if conn.has("ouid:start-at-boot") {
			_, _ = conn.call("ouid:start-at-boot", false)
		}
		if conn.has("sessions:stop-local") {
			_, _ = conn.call("sessions:stop-local")
		}
		_, _ = conn.call("ouid:stop-for-update")
	}
	drop(m)
	uninstalled := false
	if reachable {
		_, err := sshRun(host, posix(uninstallScript), nil, nil)
		if err != nil {
			log.Warn("could not delete what was installed", "host", host, "error", err.Error())
		}
		uninstalled = err == nil
	}
	deleteConfig(host)
	announce()
	return removal{Removed: true, Uninstalled: uninstalled, Machines: machineList()}
}

func connectMachine(host string) ([]info, error) {
	m, err := enabledMachine(host)
	if err != nil {
		return nil, err
	}
	m.dialNow(false)
	return machineList(), nil
}

// installMachine installs, or updates an older one, on the user's say-so.
func installMachine(host string) ([]info, error) {
	m, err := enabledMachine(host)
	if err != nil {
		return nil, err
	}
	m.waitDialing()
	if m.connection() != nil {
		mu.Lock()
		behind := m.update != nil
		mu.Unlock()
		if behind {
			// The line goes when the ouid there restarts, and the redial finds what was installed.
			if err := reinstall(m, false); err != nil {
				return nil, err
			}
		}
		return machineList(), nil
	}
	m.dialNow(true)
	m.settleAdding()
	return machineList(), nil
}

// reinstall copies this computer's ouid over the one there, which restarts onto it once its chats' turns end.
func reinstall(m *machine, force bool) error {
	f, err := probe(m.host, m)
	if err != nil {
		return err
	}
	t := parseTarget(f["system"], f["libc"])
	if t == nil {
		return fmt.Errorf("%s is not a system Ouijit runs on", m.host)
	}
	p := currentPayload()
	if p != nil && installDecision(f, p.version) == "newer" {
		return fmt.Errorf("%s has a newer Ouijit than this computer", m.host)
	}
	if err := install(m, f, *t, force); err != nil {
		return err
	}
	// The same release reads its new sandbox without restarting.
	if p != nil && f["version"] == p.version {
		m.set(func() {
			m.status = "connected"
			m.detail = ""
		})
		announce()
		return nil
	}
	if c := m.connection(); c != nil {
		if _, err := c.call("ouid:restart"); err != nil {
			return err
		}
	}
	m.set(func() {
		m.updating = true
		m.update = nil
		m.status = "connected"
		m.detail = "Updates once its chats finish"
	})
	announce()
	return nil
}

// cancelUpdate keeps the ouid there running as it is: what was installed waits for its next restart.
func cancelUpdate(host string) ([]info, error) {
	m, err := enabledMachine(host)
	if err != nil {
		return nil, err
	}
	mu.Lock()
	updating := m.updating
	mu.Unlock()
	if !updating {
		return machineList(), nil
	}
	if c := m.connection(); c != nil {
		if _, err := c.call("ouid:cancel-restart"); err != nil {
			return nil, err
		}
	}
	m.set(func() {
		m.updating = false
		m.detail = ""
		m.update = nil
		if p := currentPayload(); p != nil && m.version != "" && compareVersions(m.version, p.version) < 0 {
			m.update = &update{From: m.version, To: p.version}
		}
	})
	announce()
	return machineList(), nil
}

// retrySandbox tries again to verify a nono for it, installing it with this computer's ouid if that works.
func retrySandbox(host string) ([]info, error) {
	m, err := enabledMachine(host)
	if err != nil {
		return nil, err
	}
	if m.connection() == nil {
		m.dialNow(true)
		return machineList(), nil
	}
	if err := reinstall(m, true); err != nil {
		return nil, err
	}
	return machineList(), nil
}

// trustMachine trusts whichever ouid now answers there, as the machine was rebuilt or replaced.
func trustMachine(host string) ([]info, error) {
	m, err := enabledMachine(host)
	if err != nil {
		return nil, err
	}
	updateConfig(host, func(c *machineConfig) { c.Pin = "" })
	m.dialNow(false)
	return machineList(), nil
}

func setOption(host, option string, on bool) ([]info, error) {
	switch option {
	case "startAtBoot":
		updateConfig(host, func(c *machineConfig) { c.StartAtBoot = on })
	case "forwardAgent":
		updateConfig(host, func(c *machineConfig) { c.ForwardAgent = on })
	default:
		return nil, fmt.Errorf("No machine option %s", option)
	}
	mu.Lock()
	m := machines[host]
	mu.Unlock()
	if m != nil {
		if c := m.connection(); c != nil {
			if option == "startAtBoot" {
				if _, err := c.call("ouid:start-at-boot", on); err != nil {
					return nil, err
				}
			} else {
				// Forwarding is decided when ssh connects, so the line is dialed again with it.
				c.close()
			}
		}
	}
	announce()
	return machineList(), nil
}

type loginCommand struct {
	Command string `json:"command"`
	Cwd     string `json:"cwd"`
}

// machineLoginCommand logs in once, in a terminal where the user can answer ssh, for every later connection to use.
func machineLoginCommand(host string) loginCommand {
	args := sshArgs(host, "-o", "ControlMaster=auto", "-o", "BatchMode=no", "-o", "ControlPersist=600")
	watchLogin(host)
	words := append([]string{"env", "-u", "SSH_ASKPASS", "SSH_ASKPASS_REQUIRE=never", sshProgram()}, args...)
	words = append(words, "exit")
	for i, w := range words {
		words[i] = shellQuote(w)
	}
	home, _ := os.UserHomeDir()
	return loginCommand{Command: strings.Join(words, " "), Cwd: home}
}
