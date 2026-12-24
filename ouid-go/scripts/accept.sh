#!/bin/sh
# Builds ouid-go and runs acceptance tests against it: scripts/accept.sh [test files...]
# With no files, the whole suite. Works from any worktree of the repo: what is
# not in git (node_modules, the built CLI and holder) comes from MAIN.
set -e
MAIN=${OUIJIT_MAIN:-/Users/prentice/Ouijit/worktrees/ouijit/T-696}
HERE=$(cd "$(dirname "$0")/../.." && pwd)
export PATH="$HOME/.local/go/bin:$PATH"
(cd "$HERE/ouid-go" && go test ./internal/machines -run TestNodeIsTheOneTheAppPins >/dev/null && CGO_ENABLED=0 go build -o bin/ouid ./cmd/ouid)
[ -e "$HERE/node_modules" ] || ln -s "$MAIN/node_modules" "$HERE/node_modules"
(cd "$HERE" && node ouid-go/helper/build.mjs)
export OUID_BIN="$HERE/ouid-go/bin/ouid"
export OUIJIT_CLI="$MAIN/resources/bin/ouijit"
export OUID_RESOURCES="$MAIN/resources"
cd "$HERE"
exec npx vitest run --project acceptance "$@"
