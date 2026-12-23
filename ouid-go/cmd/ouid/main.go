// ouid: Ouijit's background server. It owns the database, the API the CLI
// calls, terminals (through their holders) and chats, so quitting the app ends
// none of them. The app is one of its clients.
package main

import (
	"fmt"
	"os"

	"github.com/ouijit/ouijit/ouid-go/internal/core"
	_ "github.com/ouijit/ouijit/ouid-go/internal/slices"
)

// version is set at build time with -ldflags "-X main.version=…".
var version = "dev"

func main() {
	core.Version = version
	opts := core.ParseArgs(os.Args[1:])
	if opts.Bridge {
		if err := core.RunBridge(opts); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}
	if err := core.Run(opts); err != nil {
		fmt.Fprintln(os.Stderr, "ouid:", err)
		os.Exit(1)
	}
}
