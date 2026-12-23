#!/bin/sh
# Runs a command (the Blood ouid, the holder, the CLI, a probe) in a world of its own under a temp
# folder, as the acceptance suite does: HOME, the XDG dirs, user data and worktrees all inside it.
#
#   scripts/ouid-blood-run.sh dist-ouid-blood/ouid           # ouid gets --user-data and --worktrees
#   scripts/ouid-blood-run.sh -- resources/bin/ouijit task list
#
# The world's path is printed first and kept; remove it when done.
set -eu
world=$(cd "$(mktemp -d "${TMPDIR:-/tmp}/ouid-blood-world.XXXXXX")" && pwd -P)
case "$world" in
/private/var/folders/* | /var/folders/* | /private/tmp/* | /tmp/*) ;;
*) echo "ouid-blood-run: refusing a world outside the temp folders: $world" >&2; exit 2 ;;
esac
mkdir -p "$world/home" "$world/data" "$world/worktrees"
echo "world: $world" >&2
unset XDG_CONFIG_HOME XDG_DATA_HOME XDG_STATE_HOME XDG_CACHE_HOME
for var in $(env | sed -n 's/^\(OUIJIT_[A-Z_]*\)=.*/\1/p'); do unset "$var"; done
export HOME="$world/home"
if [ "${1:-}" = "--" ]; then
    shift
    exec "$@"
fi
bin=$1
shift
exec "$bin" "--user-data=$world/data" "--worktrees=$world/worktrees" "$@"
