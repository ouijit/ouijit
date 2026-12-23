package orchestration

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"

	"github.com/ouijit/ouijit/ouid-go/internal/follows"
)

func uuid() string {
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	h := hex.EncodeToString(b)
	return fmt.Sprintf("%s-%s-%s-%s-%s", h[0:8], h[8:12], h[12:16], h[16:20], h[20:32])
}

func keyOf(item map[string]any) string {
	if k, ok := item["key"].(string); ok {
		return k
	}
	id, _ := item["id"].(string)
	return id
}

func encoded(v any) string {
	raw, _ := json.Marshal(v)
	return string(raw)
}

func collections(p *Part) map[string]*[]map[string]any {
	return map[string]*[]map[string]any{"chats": &p.Chats, "tasks": &p.Tasks, "automations": &p.Automations, "prs": &p.PRs}
}

// diffPart is the patch that turns before into after, or nil when nothing differs.
func diffPart(before, after *Part) map[string]any {
	patch := map[string]any{"host": after.Host, "version": before.Version + 1}
	changed := false
	if before.State != after.State {
		patch["state"] = after.State
		changed = true
	}
	old, next := collections(before), collections(after)
	for _, name := range []string{"chats", "tasks", "automations", "prs"} {
		was := map[string]string{}
		for _, item := range *old[name] {
			was[keyOf(item)] = encoded(item)
		}
		kept := map[string]bool{}
		var set []map[string]any
		for _, item := range *next[name] {
			kept[keyOf(item)] = true
			if was[keyOf(item)] != encoded(item) {
				set = append(set, item)
			}
		}
		var remove []string
		for _, item := range *old[name] {
			if !kept[keyOf(item)] {
				remove = append(remove, keyOf(item))
			}
		}
		if len(set) == 0 && len(remove) == 0 {
			continue
		}
		change := map[string]any{}
		if len(set) > 0 {
			change["set"] = set
		}
		if len(remove) > 0 {
			change["remove"] = remove
		}
		patch[name] = change
		changed = true
	}
	if encoded(before.Follows) != encoded(after.Follows) {
		patch["follows"] = after.Follows
		changed = true
	}
	if encoded(before.PRTrouble) != encoded(after.PRTrouble) {
		patch["prTrouble"] = after.PRTrouble
		changed = true
	}
	if !changed {
		return nil
	}
	return patch
}

// applyToPart is part with the patch applied, or nil when the patch does not follow on from it.
func applyToPart(part *Part, patch map[string]any) *Part {
	version := int(number(patch["version"]))
	if reset, ok := patch["reset"]; ok {
		var p Part
		switch r := reset.(type) {
		case *Part:
			p = *r
		default:
			if remarshal(reset, &p) != nil {
				return nil
			}
		}
		p.Version = version
		return &p
	}
	if part == nil || version != part.Version+1 {
		return nil
	}
	next := *part
	next.Version = version
	if s, ok := patch["state"].(string); ok {
		next.State = s
	}
	for name, items := range collections(&next) {
		var change struct {
			Set    []map[string]any `json:"set"`
			Remove []string         `json:"remove"`
		}
		raw, ok := patch[name]
		if !ok || remarshal(raw, &change) != nil {
			continue
		}
		gone := map[string]bool{}
		for _, k := range change.Remove {
			gone[k] = true
		}
		setAt := map[string]map[string]any{}
		for _, item := range change.Set {
			setAt[keyOf(item)] = item
		}
		var out []map[string]any
		for _, item := range *items {
			k := keyOf(item)
			if gone[k] {
				continue
			}
			if replaced, ok := setAt[k]; ok {
				out = append(out, replaced)
				delete(setAt, k)
				continue
			}
			out = append(out, item)
		}
		for _, item := range change.Set {
			if _, ok := setAt[keyOf(item)]; ok {
				out = append(out, item)
			}
		}
		*items = orEmpty(out)
	}
	if fs, ok := patch["follows"]; ok {
		var list []follows.Follow
		_ = remarshal(fs, &list)
		next.Follows = list
	}
	if t, ok := patch["prTrouble"]; ok {
		s, _ := t.(string)
		next.PRTrouble = optional(s)
	}
	return &next
}
