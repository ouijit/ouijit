#!/bin/sh
# Runs ouid-go by hand in a world of its own: a temp HOME, user data and
# worktrees, removed on exit. scripts/run-temp.sh [ouid binary] [extra args...]
# Prints the world's path; OUIJIT_E2E=1 is set so e2e:api hands out a token.
set -e
HERE=$(cd "$(dirname "$0")/.." && pwd)
. "$HERE/scripts/guard.sh"
BIN=${1:-$HERE/bin/ouid}
[ $# -gt 0 ] && shift
WORLD=$(mktemp -d "${TMPDIR:-/tmp}/ouid-world-XXXXXX")
trap 'rm -rf "$WORLD"' EXIT
mkdir -p "$WORLD/home" "$WORLD/data" "$WORLD/worktrees"
refuse_real_home "$WORLD/home"
echo "world: $WORLD" >&2
HOME="$WORLD/home" OUIJIT_E2E=1 "$BIN" --user-data="$WORLD/data" --worktrees="$WORLD/worktrees" "$@"
