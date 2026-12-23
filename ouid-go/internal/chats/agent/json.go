package agent

import "encoding/json"

// J is a JSON object read loosely, as the drivers read an agent's messages.
type J map[string]any

func ParseJ(raw json.RawMessage) J {
	var j J
	_ = json.Unmarshal(raw, &j)
	if j == nil {
		j = J{}
	}
	return j
}

func (j J) Obj(key string) J {
	if m, ok := j[key].(map[string]any); ok {
		return J(m)
	}
	return J{}
}

func (j J) Arr(key string) []any {
	a, _ := j[key].([]any)
	return a
}

func (j J) Objs(key string) []J {
	var out []J
	for _, v := range j.Arr(key) {
		if m, ok := v.(map[string]any); ok {
			out = append(out, J(m))
		} else {
			out = append(out, J{})
		}
	}
	return out
}

func (j J) Str(key string) (string, bool) {
	s, ok := j[key].(string)
	return s, ok
}

// S is key as a string, as String(value) would give it, or "" when absent.
func (j J) S(key string) string {
	switch v := j[key].(type) {
	case string:
		return v
	case nil:
		return ""
	case float64:
		b, _ := json.Marshal(v)
		return string(b)
	case bool:
		if v {
			return "true"
		}
		return "false"
	default:
		b, _ := json.Marshal(v)
		return string(b)
	}
}

// Text is String(value ?? '').
func (j J) Text(key string) string { return j.S(key) }

func (j J) Has(key string) bool { _, ok := j[key]; return ok }

func (j J) Num(key string) (float64, bool) {
	f, ok := j[key].(float64)
	return f, ok
}

func (j J) Bool(key string) bool { b, _ := j[key].(bool); return b }

// OptStr is a string field, or Unset where it is not a string.
func (j J) OptStr(key string) any {
	if s, ok := j[key].(string); ok {
		return s
	}
	return Unset
}
