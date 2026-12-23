package machines

import (
	"bytes"
	"encoding/json"
	"sync"

	"github.com/ouijit/ouijit/ouid-go/internal/store"
)

const machinesKey = "machines"

// machineConfig is what is kept of a machine in the global setting `machines`, shared with the app's older builds.
type machineConfig struct {
	Enabled      bool   `json:"enabled"`
	Added        bool   `json:"added"`
	ForwardAgent bool   `json:"forwardAgent"`
	StartAtBoot  bool   `json:"startAtBoot"`
	Pin          string `json:"pin,omitempty"`
	// Projects are its projects as last listed, shown while it is not connected.
	Projects json.RawMessage `json:"projects,omitempty"`
	Name     string          `json:"name,omitempty"`
	LastSeen int64           `json:"lastSeen,omitempty"`
	System   string          `json:"system,omitempty"`
	Sandbox  string          `json:"sandbox,omitempty"`
}

var (
	configMu sync.Mutex
	configs  = map[string]machineConfig{}
	// order keeps hosts as first saved: Go maps have none, and the list shows them in it.
	order []string
)

func loadConfigs() {
	raw, _ := store.GlobalSetting(machinesKey)
	configMu.Lock()
	defer configMu.Unlock()
	configs, order = map[string]machineConfig{}, nil
	if raw == "" {
		return
	}
	var kept orderedConfigs
	if json.Unmarshal([]byte(raw), &kept) == nil {
		configs, order = kept.byHost, kept.hosts
	}
}

func configFor(host string) machineConfig {
	configMu.Lock()
	defer configMu.Unlock()
	return configs[host]
}

func updateConfig(host string, patch func(*machineConfig)) {
	configMu.Lock()
	c, known := configs[host]
	patch(&c)
	configs[host] = c
	if !known {
		order = append(order, host)
	}
	raw := saved()
	configMu.Unlock()
	_ = store.SetGlobalSetting(machinesKey, raw)
}

func deleteConfig(host string) {
	configMu.Lock()
	delete(configs, host)
	for i, h := range order {
		if h == host {
			order = append(order[:i], order[i+1:]...)
			break
		}
	}
	raw := saved()
	configMu.Unlock()
	_ = store.SetGlobalSetting(machinesKey, raw)
}

func configHosts() []string {
	configMu.Lock()
	defer configMu.Unlock()
	return append([]string{}, order...)
}

func saved() string {
	b, _ := json.Marshal(orderedConfigs{byHost: configs, hosts: order})
	return string(b)
}

type orderedConfigs struct {
	byHost map[string]machineConfig
	hosts  []string
}

func (o orderedConfigs) MarshalJSON() ([]byte, error) {
	buf := []byte{'{'}
	for i, h := range o.hosts {
		if i > 0 {
			buf = append(buf, ',')
		}
		k, _ := json.Marshal(h)
		v, err := json.Marshal(o.byHost[h])
		if err != nil {
			return nil, err
		}
		buf = append(append(append(buf, k...), ':'), v...)
	}
	return append(buf, '}'), nil
}

func (o *orderedConfigs) UnmarshalJSON(b []byte) error {
	o.byHost = map[string]machineConfig{}
	dec := json.NewDecoder(bytes.NewReader(b))
	if _, err := dec.Token(); err != nil {
		return err
	}
	for dec.More() {
		t, err := dec.Token()
		if err != nil {
			return err
		}
		host, _ := t.(string)
		var c machineConfig
		if err := dec.Decode(&c); err != nil {
			return err
		}
		if _, dup := o.byHost[host]; !dup {
			o.hosts = append(o.hosts, host)
		}
		o.byHost[host] = c
	}
	return nil
}
