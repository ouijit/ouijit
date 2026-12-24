#!/bin/sh
# Stands in for the node the app starts ouid.cjs with (OUIJIT_OUID_NODE): drops
# ouid.cjs and runs ouid-go with the same arguments.
HERE=$(cd "$(dirname "$0")/.." && pwd)
. "$HERE/scripts/guard.sh"
refuse_real_home "$HOME"
shift
exec "$HERE/bin/ouid" "$@"
