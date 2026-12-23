package projects

import (
	"encoding/json"
	"net/url"
	"regexp"
	"strings"

	"github.com/ouijit/ouijit/ouid-go/internal/api"
	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
	"github.com/ouijit/ouijit/ouid-go/internal/store"
)

type Lens struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Instruction string `json:"instruction"`
}

var (
	isUUID     = regexp.MustCompile(`(?i)^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$`)
	lensAgents = []string{"claude", "codex", "pi"}
)

func lensesKey(project string) string    { return "lens:list:" + project }
func lensAgentKey(project string) string { return "lens:agent:" + project }

// Lenses are a project's lenses; one stored without a readable id gets one, written back.
func Lenses(project string) []Lens {
	raw, _ := store.GlobalSetting(lensesKey(project))
	var stored []map[string]any
	_ = json.Unmarshal([]byte(raw), &stored)
	out := []Lens{}
	minted := false
	for _, entry := range stored {
		name, okName := entry["name"].(string)
		instruction, okInstruction := entry["instruction"].(string)
		if !okName || !okInstruction {
			continue
		}
		id, _ := entry["id"].(string)
		if !isUUID.MatchString(id) {
			id, minted = uuid(), true
		}
		out = append(out, Lens{ID: id, Name: name, Instruction: instruction})
	}
	if minted {
		_ = setJSON(lensesKey(project), out)
	}
	return out
}

func saveLens(project string, lens Lens) (Lens, error) {
	lenses := Lenses(project)
	lens.Name, lens.Instruction = strings.TrimSpace(lens.Name), strings.TrimSpace(lens.Instruction)
	at := -1
	for i, l := range lenses {
		if lens.ID != "" && l.ID == lens.ID {
			at = i
		}
	}
	if at >= 0 {
		lenses[at] = lens
	} else {
		lens.ID = uuid()
		lenses = append(lenses, lens)
	}
	return lens, setJSON(lensesKey(project), lenses)
}

func deleteLens(project, id string) error {
	kept := []Lens{}
	for _, l := range Lenses(project) {
		if l.ID != id {
			kept = append(kept, l)
		}
	}
	return setJSON(lensesKey(project), kept)
}

func lensAgentChoice(project string) string {
	v, _ := store.GlobalSetting(lensAgentKey(project))
	return v
}

func findLens(lenses []Lens, segment string) (Lens, error) {
	wanted, err := url.PathUnescape(segment)
	if err != nil {
		wanted = segment
	}
	for _, l := range lenses {
		if l.ID == wanted {
			return l, nil
		}
	}
	for _, l := range lenses {
		if l.Name == wanted {
			return l, nil
		}
	}
	return Lens{}, api.Errorf(404, "No lens %s", wanted)
}

func lensInput(body map[string]any, current Lens) (Lens, error) {
	read := func(key, fallback string) (string, error) {
		v, ok := body[key]
		if !ok || v == nil {
			v = fallback
		}
		s, ok := v.(string)
		if !ok || strings.TrimSpace(s) == "" {
			return "", api.Errorf(400, "Missing %s", key)
		}
		return strings.TrimSpace(s), nil
	}
	name, err := read("name", current.Name)
	if err != nil {
		return Lens{}, err
	}
	instruction, err := read("instruction", current.Instruction)
	if err != nil {
		return Lens{}, err
	}
	return Lens{ID: current.ID, Name: name, Instruction: instruction}, nil
}

func refuseNameTaken(lenses []Lens, name, except string) error {
	for _, l := range lenses {
		if l.ID != except && l.Name == name {
			return api.Errorf(409, `A lens called "%s" already exists`, name)
		}
	}
	return nil
}

func withProject(f func(r *api.Request, project string) (any, error)) api.Handler {
	return func(r *api.Request) (any, error) {
		project, err := r.Project()
		if err != nil {
			return nil, err
		}
		return f(r, project)
	}
}

func init() {
	ipc.Handle("lens:list", func(a ipc.Args) (any, error) { return Lenses(a.String(0)), nil })
	ipc.Handle("lens:save", func(a ipc.Args) (any, error) {
		var in Lens
		_ = a.Bind(1, &in)
		lens, err := saveLens(a.String(0), in)
		ipc.Push("lens:list-changed", a.String(0))
		return lens, err
	})
	ipc.Handle("lens:delete", func(a ipc.Args) (any, error) {
		err := deleteLens(a.String(0), a.String(1))
		ipc.Push("lens:list-changed", a.String(0))
		return success(err), nil
	})
	ipc.Handle("lens:agent", func(a ipc.Args) (any, error) {
		if v := lensAgentChoice(a.String(0)); v != "" {
			return v, nil
		}
		return nil, nil
	})
	ipc.Handle("lens:set-agent", func(a ipc.Args) (any, error) {
		return success(store.SetGlobalSetting(lensAgentKey(a.String(0)), a.String(1))), nil
	})

	api.Handle("GET", "project-lenses", withProject(func(_ *api.Request, project string) (any, error) {
		return Lenses(project), nil
	}))
	api.Handle("GET", "lens-agent", withProject(func(_ *api.Request, project string) (any, error) {
		agent := lensAgentChoice(project)
		if agent == "" {
			agent = "auto"
		}
		return map[string]any{"agent": agent}, nil
	}))
	api.Handle("PUT", "lens-agent", withProject(func(r *api.Request, project string) (any, error) {
		agent := r.Body["agent"]
		if agent != "auto" && !oneOf(agent, lensAgents) {
			return nil, api.Errorf(400, "Invalid agent: %s. Must be auto or one of: %s", jsString(agent), strings.Join(lensAgents, ", "))
		}
		stored := agent.(string)
		if stored == "auto" {
			stored = ""
		}
		if err := store.SetGlobalSetting(lensAgentKey(project), stored); err != nil {
			return nil, err
		}
		return map[string]any{"agent": agent}, nil
	}), api.Mutating())
	api.Handle("POST", "project-lenses", withProject(func(r *api.Request, project string) (any, error) {
		input, err := lensInput(r.Body, Lens{})
		if err != nil {
			return nil, err
		}
		if err := refuseNameTaken(Lenses(project), input.Name, ""); err != nil {
			return nil, err
		}
		return saveLens(project, input)
	}), api.Mutating())
	api.Handle("PUT", "project-lenses/:lens", withProject(func(r *api.Request, project string) (any, error) {
		lenses := Lenses(project)
		lens, err := findLens(lenses, r.Params["lens"])
		if err != nil {
			return nil, err
		}
		input, err := lensInput(r.Body, lens)
		if err != nil {
			return nil, err
		}
		if err := refuseNameTaken(lenses, input.Name, lens.ID); err != nil {
			return nil, err
		}
		return saveLens(project, input)
	}), api.Mutating())
	api.Handle("DELETE", "project-lenses/:lens", withProject(func(r *api.Request, project string) (any, error) {
		lens, err := findLens(Lenses(project), r.Params["lens"])
		if err != nil {
			return nil, err
		}
		return lens, deleteLens(project, lens.ID)
	}), api.Mutating())
}
