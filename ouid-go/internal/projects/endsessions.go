package projects

import "github.com/ouijit/ouijit/ouid-go/internal/sessions"

func init() {
	OnRemoved(func(path string) { sessions.EndProject(func(p string) bool { return p == path }) })
}
