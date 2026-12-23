package terminals

import (
	"encoding/json"
	"sync"

	"github.com/ouijit/ouijit/ouid-go/internal/api"
	"github.com/ouijit/ouijit/ouid-go/internal/core"
	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
	"github.com/ouijit/ouijit/ouid-go/internal/sessions"
)

var (
	labelMu        sync.Mutex
	labelListeners []func(id, label string)
)

// OnLabel hears a card renamed from the window, a chat's as well as a terminal's.
func OnLabel(f func(id, label string)) {
	labelMu.Lock()
	labelListeners = append(labelListeners, f)
	labelMu.Unlock()
}

type spawnRequest struct {
	Options
	Sandbox json.RawMessage `json:"sandbox"`
	PtyID   string          `json:"ptyId"`
}

func init() {
	ipc.Handle("pty:spawn", func(a ipc.Args) (any, error) {
		var req spawnRequest
		if err := a.Bind(0, &req); err != nil {
			return SpawnResult{Error: err.Error()}, nil
		}
		return Spawn(req.Options, req.PtyID, ResolveSandbox(req.Options.project(), req.Sandbox), SpawnExtras{}), nil
	})
	ipc.On("pty:write", func(a ipc.Args) { Write(a.String(0), a.Bytes(1)) })
	ipc.On("pty:resize", func(a ipc.Args) { Resize(a.String(0), int(a.Int(1)), int(a.Int(2))) })
	ipc.On("pty:kill", func(a ipc.Args) { Kill(a.String(0)) })
	ipc.Handle("pty:get-active-sessions", func(ipc.Args) (any, error) { return Active(), nil })
	ipc.Handle("pty:reconnect", func(a ipc.Args) (any, error) { return Reconnect(a.String(0)), nil })
	ipc.On("pty:set-label", func(a ipc.Args) {
		id, label := a.String(0), a.String(1)
		SetLabel(id, label)
		labelMu.Lock()
		ls := append([]func(string, string){}, labelListeners...)
		labelMu.Unlock()
		for _, l := range ls {
			l(id, label)
		}
	})

	ipc.Handle("card:states", func(ipc.Args) (any, error) { return CardStates(), nil })
	ipc.On("card:set-state", func(a ipc.Args) {
		var state map[string]any
		_ = a.Bind(1, &state)
		SetCardState(a.String(0), state)
	})
	OnExit(func(ptyID string, _ *Record, _ int) { ForgetCard(ptyID) })

	ipc.Handle("sessions:local", func(ipc.Args) (any, error) { return LocalSessions(), nil })
	ipc.Handle("sessions:stop-local", func(ipc.Args) (any, error) { return map[string]int{"left": StopLocal()}, nil })
	if !ipc.HasHandler("sessions:summary") {
		ipc.Handle("sessions:summary", func(ipc.Args) (any, error) { return []MachineSessions{LocalSessions()}, nil })
	}
	if !ipc.HasHandler("sessions:stop-all") {
		ipc.Handle("sessions:stop-all", func(a ipc.Args) (any, error) {
			if !a.IsNull(0) {
				return map[string]int{"left": 0}, nil
			}
			return map[string]int{"left": StopLocal()}, nil
		})
	}

	ipc.Handle("sandbox:custom-config", func(a ipc.Args) (any, error) {
		if command := customCommand(a.String(0)); command != "" {
			return map[string]string{"command": command}, nil
		}
		return map[string]string{}, nil
	})
	ipc.Handle("sandbox:set-custom-config", func(a ipc.Args) (any, error) {
		var config struct {
			Command string `json:"command"`
		}
		_ = a.Bind(1, &config)
		return setCustomCommand(a.String(0), config.Command), nil
	})
	if !ipc.HasHandler("sandbox:status") {
		ipc.Handle("sandbox:status", func(a ipc.Args) (any, error) {
			custom := map[string]any{"providerId": "custom", "available": false, "detail": "Set a launcher first."}
			if customCommand(a.String(0)) != "" {
				custom["available"], custom["detail"] = true, "Ready"
			}
			return []map[string]any{{"providerId": "nono", "available": false, "detail": "Not installed"}, custom}, nil
		})
	}

	sessions.Provide("terminal", listed)
	sessions.ProvideEnd("terminal", Kill)
	api.HookStatus = recordHookStatus

	core.BeforeListen = append(core.BeforeListen, installShellIntegration)
	core.AtRecover(recoverTerminals)
	core.AtStop(50, func(how core.How) {
		if how == core.Shutdown {
			endAll()
		} else {
			detachAll()
		}
		FlushCards()
	})
}
