package projects

import (
	_ "embed"
	"encoding/json"
	"regexp"
	"strings"
	"unicode/utf16"

	"github.com/ouijit/ouijit/ouid-go/internal/api"
	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
	"github.com/ouijit/ouijit/ouid-go/internal/store"
)

// presets.json is src/theme/presets.ts's PRESET_THEMES, which the app also
// ships; regenerate it when those change.
//
//go:embed presets.json
var presetsJSON []byte

const (
	themePreferenceKey = "ui:theme"
	customThemesKey    = "ui:customThemes"
)

type customTheme struct {
	ID     string            `json:"id"`
	Name   string            `json:"name"`
	Base   string            `json:"base"`
	Tokens map[string]string `json:"tokens"`
}

var (
	presetThemes []json.RawMessage
	presetIDs    []string
	tokenName    = regexp.MustCompile(`^--[a-z0-9-]+$`)
	tokenValue   = regexp.MustCompile(`^[^;{}<>]+$`)
)

func jsLength(s string) int { return len(utf16.Encode([]rune(s))) }

func parseCustomTheme(v any) *customTheme {
	obj, ok := v.(map[string]any)
	if !ok {
		return nil
	}
	id, _ := obj["id"].(string)
	name, _ := obj["name"].(string)
	base, _ := obj["base"].(string)
	tokens, ok := obj["tokens"].(map[string]any)
	if id == "" || jsLength(id) > 64 || name == "" || jsLength(name) > 64 || (base != "dark" && base != "light") || !ok {
		return nil
	}
	theme := &customTheme{ID: id, Name: name, Base: base, Tokens: map[string]string{}}
	for k, raw := range tokens {
		val, ok := raw.(string)
		if !ok || !tokenName.MatchString(k) || !tokenValue.MatchString(val) {
			return nil
		}
		theme.Tokens[k] = val
	}
	return theme
}

func readCustomThemes() []customTheme {
	raw, _ := store.GlobalSetting(customThemesKey)
	var list []any
	if raw == "" || json.Unmarshal([]byte(raw), &list) != nil {
		return []customTheme{}
	}
	out := []customTheme{}
	for _, v := range list {
		if t := parseCustomTheme(v); t != nil {
			out = append(out, *t)
		}
	}
	return out
}

func isThemePreference(p string) bool {
	return p == "system" || p == "dark" || p == "light" || strings.HasPrefix(p, "custom:")
}

func isPreset(id string) bool { return oneOf(id, presetIDs) }

func getThemes(*api.Request) (any, error) {
	preference, _ := store.GlobalSetting(themePreferenceKey)
	if !isThemePreference(preference) {
		preference = "system"
	}
	return map[string]any{"preference": preference, "presets": presetThemes, "customThemes": readCustomThemes()}, nil
}

func putThemePreference(r *api.Request) (any, error) {
	preference, ok := r.Str("preference")
	if !ok || !isThemePreference(preference) {
		return nil, api.Errorf(400, "Invalid preference: must be system, light, dark, or custom:<id>")
	}
	if id, custom := strings.CutPrefix(preference, "custom:"); custom {
		found := isPreset(id)
		for _, t := range readCustomThemes() {
			found = found || t.ID == id
		}
		if !found {
			return nil, api.Errorf(404, "No theme with id '%s'", id)
		}
	}
	if err := store.SetGlobalSetting(themePreferenceKey, preference); err != nil {
		return nil, err
	}
	return map[string]any{"success": true, "preference": preference}, nil
}

func putCustomTheme(r *api.Request) (any, error) {
	body := map[string]any{}
	for k, v := range r.Body {
		body[k] = v
	}
	body["id"] = r.Params["id"]
	theme := parseCustomTheme(body)
	if theme == nil {
		return nil, api.Errorf(400, `Invalid theme: needs "name", "base" ("dark" or "light"), and a "tokens" object of --token overrides`)
	}
	list := []customTheme{}
	for _, t := range readCustomThemes() {
		if t.ID != theme.ID {
			list = append(list, t)
		}
	}
	if err := setJSON(customThemesKey, append(list, *theme)); err != nil {
		return nil, err
	}
	return map[string]any{"success": true, "theme": theme}, nil
}

func deleteCustomTheme(r *api.Request) (any, error) {
	id := r.Params["id"]
	list := readCustomThemes()
	kept := []customTheme{}
	for _, t := range list {
		if t.ID != id {
			kept = append(kept, t)
		}
	}
	if len(kept) == len(list) {
		return nil, api.Errorf(404, "No custom theme with id '%s'", id)
	}
	if err := setJSON(customThemesKey, kept); err != nil {
		return nil, err
	}
	if preference, _ := store.GlobalSetting(themePreferenceKey); preference == "custom:"+id && !isPreset(id) {
		if err := store.SetGlobalSetting(themePreferenceKey, "system"); err != nil {
			return nil, err
		}
	}
	return map[string]any{"success": true}, nil
}

func init() {
	_ = json.Unmarshal(presetsJSON, &presetThemes)
	for _, raw := range presetThemes {
		var t struct{ ID string }
		_ = json.Unmarshal(raw, &t)
		presetIDs = append(presetIDs, t.ID)
	}

	api.Handle("GET", "themes", getThemes)
	api.Handle("PUT", "themes/preference", putThemePreference, api.Mutating())
	api.Handle("PUT", "themes/custom/:id", putCustomTheme, api.Mutating())
	api.Handle("DELETE", "themes/custom/:id", deleteCustomTheme, api.Mutating())
	api.After(func(r *api.Request, route *api.Route, _ any) {
		if !route.Mutating || len(r.Segments) == 0 {
			return
		}
		switch r.Segments[0] {
		case "themes":
			ipc.Push("cli:theme-changed")
		case "project-lenses", "lens-agent":
			ipc.Push("lens:list-changed", r.Query.Get("project"))
		}
	})
}
