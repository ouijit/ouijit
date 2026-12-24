#!/bin/sh
# Regenerates internal/cliapi/install/home from what the TypeScript ouid writes
# into a fresh HOME at start: scripts/capture-home.sh [path/to/ouid.cjs]
# The bundled ouijit and nono binaries are left out; ouid copies those from its resources.
set -e
MAIN=${OUIJIT_MAIN:-/Users/prentice/Ouijit/worktrees/ouijit/T-696}
OUID=${1:-$MAIN/dist-ouid/ouid.cjs}
HERE=$(cd "$(dirname "$0")/.." && pwd)
. "$HERE/scripts/guard.sh"
WORLD=$(mktemp -d)
trap 'pkill -f "user-data=$WORLD/data" || true; rm -rf "$WORLD"' EXIT
mkdir -p "$WORLD/home" "$WORLD/data"
refuse_real_home "$WORLD/home"
HOME="$WORLD/home" OUIJIT_E2E=1 OUID_RESOURCES="$MAIN/resources" \
  node "$OUID" --user-data="$WORLD/data" --worktrees="$WORLD/worktrees" 2>/dev/null &
while [ ! -e "$WORLD/home/.config/opencode/plugins/ouijit.ts" ]; do sleep 0.2; done
sleep 1
OUT="$HERE/internal/cliapi/install/home"
rm -rf "$OUT"
mkdir -p "$OUT"
(cd "$WORLD/home" && find .config -type f ! -path '*/bin/ouijit' ! -path '*/bin/nono' ! -name .migrated-to-wrapper | while read -r f; do
  mkdir -p "$OUT/$(dirname "$f")"
  cp -p "$f" "$OUT/$f"
done)
