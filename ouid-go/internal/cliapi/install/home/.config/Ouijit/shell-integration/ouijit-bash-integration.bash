# Ouijit bash integration — sources .bashrc then fixes PATH.
# Only if readable — a sandbox may deny it, and sourcing a denied file
# errors loudly instead of being skipped.
if [ -r "$HOME/.bashrc" ]; then
  . "$HOME/.bashrc"
fi

# Under a filesystem sandbox the user's history file is denied; point HISTFILE
# at /dev/null (after .bashrc, which may set it) so history writes are not
# attempted against a denied path. Gated so ordinary terminals keep history.
if [ -n "$OUIJIT_SANDBOX_NO_HISTORY" ]; then
  HISTFILE=/dev/null
fi

# Fix PATH: remove wrapper dir, re-prepend it
PATH=":$PATH:"
PATH="${PATH//:$OUIJIT_WRAPPER_DIR:/:}"
PATH="${PATH#:}"
PATH="${PATH%:}"
PATH="$OUIJIT_WRAPPER_DIR:$PATH"
export PATH

# Emit OSC 133;D;<exit_code> after each command so the renderer can detect
# the prior command's exit code without the PTY actually exiting. Skips the
# very first prompt. Prepended to PROMPT_COMMAND so $? still reflects the
# user command rather than a previously-installed hook.
_ouijit_emit_exit_code() {
  local code=$?
  if [ -n "$_OUIJIT_HAS_RUN" ]; then
    printf "\033]133;D;%d\007" "$code"
  fi
  _OUIJIT_HAS_RUN=1
  return $code
}

_ouijit_startup_command=${OUIJIT_STARTUP_COMMAND-}
unset OUIJIT_STARTUP_COMMAND
_ouijit_run_startup_command() {
  [ -n "$_ouijit_startup_command" ] || return
  local cmd=$_ouijit_startup_command
  _ouijit_startup_command=
  eval "( $cmd"$'\n'")"
  printf "\033]133;D;%d\007" "$?"
}
PROMPT_COMMAND="_ouijit_emit_exit_code
$PROMPT_COMMAND
_ouijit_run_startup_command"
