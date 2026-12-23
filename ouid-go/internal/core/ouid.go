package core

import (
	"errors"
	"net/url"
	"os"
	"path/filepath"
	"runtime"

	"github.com/ouijit/ouijit/ouid-go/internal/api"
	"github.com/ouijit/ouijit/ouid-go/internal/auth"
	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
	"github.com/ouijit/ouijit/ouid-go/internal/paths"
	"github.com/ouijit/ouijit/ouid-go/internal/store"
)

func init() {
	ipc.Handle("ouid:status", func(ipc.Args) (any, error) {
		return map[string]any{"version": Version, "pid": os.Getpid(), "apiPort": api.Port(), "draining": Draining()}, nil
	})
	ipc.Handle("ouid:restart", func(ipc.Args) (any, error) {
		StopFor(Restart, "asked to restart")
		return nil, nil
	})
	ipc.Handle("ouid:cancel-restart", func(ipc.Args) (any, error) { return CancelDrain(), nil })
	ipc.Handle("ouid:stop-for-update", func(ipc.Args) (any, error) {
		StopForUpdate()
		return nil, nil
	})
	ipc.Handle("ouid:owner", func(a ipc.Args) (any, error) {
		SetOwner(a.String(0))
		return nil, nil
	})
	ipc.Handle("ouid:full-disk-access", func(ipc.Args) (any, error) { return hasFullDiskAccess(), nil })
	ipc.Handle("ouid:roots", func(ipc.Args) (any, error) { return roots(), nil })
	ipc.Handle("ouid:api", forwardedAPI)
	ipc.Handle("ouid:linger", func(ipc.Args) (any, error) { return linger(), nil })
	ipc.Handle("ouid:start-at-boot", func(a ipc.Args) (any, error) { return nil, startAtBoot(a.Bool(0)) })
	ipc.Handle("ouid:agent-socket", func(a ipc.Args) (any, error) {
		RegisterAgentSocket(a.String(0))
		return nil, nil
	})
}

func roots() []string {
	out := []string{paths.Home(), paths.Worktrees()}
	rows, err := store.DB().Query(`SELECT path FROM projects ORDER BY sort_order, name COLLATE NOCASE`)
	if err != nil {
		return out
	}
	defer rows.Close()
	for rows.Next() {
		var p string
		if rows.Scan(&p) != nil {
			continue
		}
		if _, err := os.Stat(p); err == nil || IsProtected(p) {
			out = append(out, p)
		}
	}
	return out
}

type forwardedCall struct {
	Method      string         `json:"method"`
	Segments    []string       `json:"segments"`
	Query       [][2]string    `json:"query"`
	Body        map[string]any `json:"body"`
	FromSandbox *struct {
		Scope auth.Scope `json:"scope"`
	} `json:"fromSandbox"`
}

// forwardedAPI runs a call another machine's ouid forwards, as the host,
// narrowed to a sandbox's scope where the caller was sandboxed there.
func forwardedAPI(a ipc.Args) (any, error) {
	var call forwardedCall
	if err := a.Bind(0, &call); err != nil {
		return nil, err
	}
	query := url.Values{}
	for _, kv := range call.Query {
		query.Add(kv[0], kv[1])
	}
	if call.Body == nil {
		call.Body = map[string]any{}
	}
	caller := api.Caller{Context: auth.Context{Scope: auth.Host}, Access: "all", Forwarded: true}
	if call.FromSandbox != nil {
		caller.Scope = call.FromSandbox.Scope
		caller.Sandboxed = true
	}
	answer := make(chan map[string]any, 1)
	go api.Run(&api.Request{Method: call.Method, Segments: call.Segments, Query: query, Body: call.Body, Caller: caller},
		func(status int, data any) { answer <- map[string]any{"status": status, "data": data} })
	return <-answer, nil
}

// fullDiskAccessProbes are readable only with Full Disk Access, refused
// without a prompt; which exist depends on the macOS release.
var fullDiskAccessProbes = [][]string{
	{"Library", "Application Support", "com.apple.TCC", "TCC.db"},
	{"Library", "Safari"},
	{"Library", "Containers", "com.apple.stocks"},
}

func hasFullDiskAccess() bool {
	if runtime.GOOS != "darwin" {
		return true
	}
	refused := false
	for _, segments := range fullDiskAccessProbes {
		target := filepath.Join(append([]string{paths.Home()}, segments...)...)
		info, err := os.Stat(target)
		if err == nil {
			if info.IsDir() {
				_, err = os.ReadDir(target)
			} else {
				var f *os.File
				if f, err = os.Open(target); err == nil {
					f.Close()
				}
			}
		}
		if err == nil {
			return true
		}
		if errors.Is(err, os.ErrPermission) {
			refused = true
		}
	}
	return !refused
}
