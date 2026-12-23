package machines

import (
	"encoding/json"
	"sync"

	"github.com/ouijit/ouijit/ouid-go/internal/api"
	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
)

// connectedNow are the machines with a line up, each with the connection it rides.
func connectedNow() []*machine {
	var out []*machine
	for _, m := range all() {
		if m.connection() != nil {
			out = append(out, m)
		}
	}
	return out
}

func (m *machine) name() string {
	if n := configFor(m.host).Name; n != "" {
		return n
	}
	return m.host
}

// eachConnected asks every connected machine at once, keeping the answers that came, in machine order.
func eachConnected(ask func(m *machine, c *conn) (any, bool)) []any {
	ms := connectedNow()
	answers := make([]any, len(ms))
	found := make([]bool, len(ms))
	var wg sync.WaitGroup
	for i, m := range ms {
		c := m.connection()
		if c == nil {
			continue
		}
		wg.Add(1)
		go func() {
			defer wg.Done()
			answers[i], found[i] = ask(m, c)
		}()
	}
	wg.Wait()
	var out []any
	for i, a := range answers {
		if found[i] {
			out = append(out, a)
		}
	}
	return out
}

// allSessions are this machine's sessions, then each connected machine's, as its own ouid counts them.
func allSessions() (any, error) {
	local, err := ipc.Invoke("sessions:local", nil)
	if err != nil {
		return nil, err
	}
	remote := eachConnected(func(m *machine, c *conn) (any, bool) {
		raw, err := c.call("sessions:local")
		if err != nil {
			log.Warn("could not count sessions", "host", m.host, "error", err.Error())
			return nil, false
		}
		counted, ok := decode(raw)
		record, isRecord := counted.(map[string]any)
		if !ok || !isRecord {
			return nil, false
		}
		place := func(list any) []any {
			items, _ := list.([]any)
			out := []any{}
			for _, item := range items {
				if row, ok := item.(map[string]any); ok {
					if p, ok := row["projectPath"].(string); ok {
						row["projectPath"] = remotePath(m.host, p)
					}
					out = append(out, row)
				}
			}
			return out
		}
		record["host"] = m.host
		record["name"] = m.name()
		record["waiting"] = place(record["waiting"])
		record["sessions"] = place(record["sessions"])
		return record, true
	})
	return append([]any{local}, remote...), nil
}

// stopSessions stops the sessions on one machine, by host, or on every machine with none.
func stopSessions(args ipc.Args) (any, error) {
	host := ""
	if !args.IsNull(0) {
		host = args.String(0)
	}
	left := 0
	if host == "" {
		answer, err := ipc.Invoke("sessions:stop-local", nil)
		if err != nil {
			return nil, err
		}
		left += leftOf(encode(answer))
	}
	for _, n := range eachConnected(func(m *machine, c *conn) (any, bool) {
		if host != "" && m.host != host {
			return 0, false
		}
		raw, err := c.call("sessions:stop-local")
		if err != nil {
			log.Warn("could not stop sessions", "host", m.host, "error", err.Error())
			return 1, true
		}
		return leftOf(raw), true
	}) {
		left += n.(int)
	}
	return map[string]int{"left": left}, nil
}

func leftOf(raw json.RawMessage) int {
	var answer struct {
		Left int `json:"left"`
	}
	_ = json.Unmarshal(raw, &answer)
	return answer.Left
}

// workingElsewhere names the connected machines where an agent has a turn running.
func workingElsewhere() []string {
	names := []string{}
	for _, n := range eachConnected(func(m *machine, c *conn) (any, bool) {
		raw, err := c.call("sessions:local")
		if err != nil {
			return nil, false
		}
		var counted struct {
			Working int `json:"working"`
		}
		if json.Unmarshal(raw, &counted) != nil || counted.Working == 0 {
			return nil, false
		}
		return m.name(), true
	}) {
		names = append(names, n.(string))
	}
	return names
}

func createOn(machineName, project string, r *api.Request) (any, error) {
	scope := ""
	if r.Caller.Sandboxed {
		scope = string(r.Caller.Scope)
	}
	return CreateProjectOn(machineName, project, scope)
}
