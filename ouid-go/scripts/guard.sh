# Sourced by the run scripts. A server, holder or CLI started by hand runs in a
# temp HOME and never in the user's own: refuse_real_home <home> fails otherwise.
REAL_HOME=$(eval echo "~$(id -un)")
refuse_real_home() {
  case "$(cd "$1" 2>/dev/null && pwd -P)" in
    "" | "$(cd "$REAL_HOME" && pwd -P)" | "$(cd "$REAL_HOME" && pwd -P)"/.*)
      echo "refusing to run with HOME=$1: use a temp folder" >&2
      exit 1 ;;
  esac
}
unset XDG_CONFIG_HOME XDG_DATA_HOME XDG_STATE_HOME XDG_CACHE_HOME OUIJIT_USER_DATA OUIJIT_API_URL OUIJIT_API_TOKEN OUIJIT_SESSION_ID
