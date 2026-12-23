# Ouijit zsh integration — ensures wrapper dir stays first in PATH.
_ouijit_fix_path() {
  PATH=":$PATH:"
  PATH="${PATH//:$OUIJIT_WRAPPER_DIR:/:}"
  PATH="${PATH#:}"
  PATH="${PATH%:}"
  PATH="$OUIJIT_WRAPPER_DIR:$PATH"
  export PATH
  # Self-remove after first invocation
  precmd_functions=(${precmd_functions:#_ouijit_fix_path})
  preexec_functions=(${preexec_functions:#_ouijit_fix_path})
}
precmd_functions+=(_ouijit_fix_path)
preexec_functions+=(_ouijit_fix_path)

# Emit OSC 133;D;<exit_code> after each command so the renderer can detect
# the prior command's exit code without the PTY actually exiting. Skips the
# very first prompt (no command has run yet). Registered from .zshrc.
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
  setopt localoptions localtraps
  trap : INT
  PATH=":$PATH:"
  PATH="${PATH//:$OUIJIT_WRAPPER_DIR:/:}"
  PATH="${PATH#:}"
  PATH="${PATH%:}"
  PATH="$OUIJIT_WRAPPER_DIR:$PATH"
  export PATH
  eval "( $cmd"$'\n'")"
  printf "\033]133;D;%d\007" "$?"
}
