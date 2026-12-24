#!/bin/sh
# Runs the Playwright e2e suite in a temp HOME against either server:
# scripts/e2e.sh go|ts [playwright args...]
set -e
HERE=$(cd "$(dirname "$0")/../.." && pwd)
. "$HERE/ouid-go/scripts/guard.sh"
SERVER=${1:?go or ts}
shift
cd "$HERE"
node e2e/build.mjs
if [ "$SERVER" = go ]; then
  (cd ouid-go && PATH="$HOME/.local/go/bin:$PATH" CGO_ENABLED=0 go build -o bin/ouid ./cmd/ouid)
  node ouid-go/helper/build.mjs
  export OUIJIT_OUID_NODE="$HERE/ouid-go/scripts/ouid-as-node.sh"
fi
WORLD=$(mktemp -d "${TMPDIR:-/tmp}/ouid-e2e-XXXXXX")
trap 'rm -rf "$WORLD"' EXIT
mkdir -p "$WORLD/home"
refuse_real_home "$WORLD/home"
HOME="$WORLD/home" node_modules/.bin/playwright test --config e2e/playwright.config.ts "$@"
