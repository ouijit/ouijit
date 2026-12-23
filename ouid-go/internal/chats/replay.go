package chats

import (
	"github.com/ouijit/ouijit/ouid-go/internal/chats/agent"
	"github.com/ouijit/ouijit/ouid-go/internal/chats/cassette"
	"github.com/ouijit/ouijit/ouid-go/internal/core"
)

func replaying() bool { return core.E2E && cassette.Spec() != "" }

// replayed is the launch, or under a test run with a recording, the process that replays it.
func replayed(l agent.Launch) (agent.Launch, error) {
	if !replaying() {
		return l, nil
	}
	file, args, err := cassette.Next(cassette.Spec(), l.Cwd)
	if err != nil {
		return agent.Launch{}, err
	}
	l.File, l.Args = file, args
	return l, nil
}

func standIn() {
	if spec := cassette.Spec(); core.E2E && spec != "" {
		if err := cassette.StandIn(spec); err != nil {
			log.Error("recorded agents unavailable", "error", err.Error())
		}
	}
}
