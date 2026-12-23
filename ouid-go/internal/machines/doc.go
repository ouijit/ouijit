// Package machines is other computers reached over SSH. Each runs an ouid of
// its own, which this one installs and starts there and talks to through
// `ouid --bridge` on the far end of an `ssh -T`. Their projects, terminals and
// chats join this ouid's, so a window shows them all and every call about one
// goes to the machine it is on.
//
// A remote path travels as `ssh://<host><path>`; ids are random enough to be
// unique across machines, so they keep their own and are routed by which
// machine has reported them.
package machines

import (
	"github.com/ouijit/ouijit/ouid-go/internal/api"
	"github.com/ouijit/ouijit/ouid-go/internal/core"
	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
)

func init() {
	if installedThere() {
		configureInstalled()
	}
	core.Bridged = append(core.Bridged, bridgeAgent)
	core.Routes.Route = routeCall
	core.Routes.SendRoute = routeSend
	api.Elsewhere = elsewhere
	api.Widen = widen
	registerRoutes()
	registerHandlers()
	// A client's first project list includes a machine's projects only once the machine is registered.
	core.BeforeListen = append(core.BeforeListen, syncMachines)
	core.AtStop(10, func(core.How) { stopMachines() })
}

func registerHandlers() {
	ipc.Handle("machines:list", func(ipc.Args) (any, error) { return machineList(), nil })
	ipc.Handle("machines:refresh-agents", func(ipc.Args) (any, error) {
		refreshAgents()
		return nil, nil
	})
	ipc.Handle("machines:set-enabled", func(a ipc.Args) (any, error) { return setEnabled(a.String(0), a.Bool(1)), nil })
	ipc.Handle("machines:add", func(a ipc.Args) (any, error) { return addMachine(a.String(0), a.String(1)) })
	ipc.Handle("machines:install", func(a ipc.Args) (any, error) { return installMachine(a.String(0)) })
	ipc.Handle("machines:trust", func(a ipc.Args) (any, error) { return trustMachine(a.String(0)) })
	ipc.Handle("machines:connect", func(a ipc.Args) (any, error) { return connectMachine(a.String(0)) })
	ipc.Handle("machines:login-command", func(a ipc.Args) (any, error) { return machineLoginCommand(a.String(0)), nil })
	ipc.Handle("machines:set-option", func(a ipc.Args) (any, error) { return setOption(a.String(0), a.String(1), a.Bool(2)) })
	ipc.Handle("machines:cancel-add", func(a ipc.Args) (any, error) { return cancelAdd(a.String(0)), nil })
	ipc.Handle("machines:remove", func(a ipc.Args) (any, error) { return removeMachine(a.String(0), a.Bool(1)), nil })
	ipc.Handle("machines:ssh-hosts", func(ipc.Args) (any, error) { return sshHostTargets(), nil })
	ipc.Handle("machines:cancel-update", func(a ipc.Args) (any, error) { return cancelUpdate(a.String(0)) })
	ipc.Handle("machines:retry-sandbox", func(a ipc.Args) (any, error) { return retrySandbox(a.String(0)) })

	ipc.Handle("ouid:roots", func(ipc.Args) (any, error) { return roots(), nil })
	ipc.Handle("ouid:api", runForwarded)
	ipc.Handle("ouid:linger", func(ipc.Args) (any, error) { return linger(), nil })
	ipc.Handle("ouid:start-at-boot", func(a ipc.Args) (any, error) { return nil, startAtBoot(a.Bool(0)) })
	ipc.Handle("ouid:agent-socket", func(a ipc.Args) (any, error) {
		registerAgent(a.String(0))
		return nil, nil
	})
	ipc.Handle("linear:relay-answer", answerRelay)
}
