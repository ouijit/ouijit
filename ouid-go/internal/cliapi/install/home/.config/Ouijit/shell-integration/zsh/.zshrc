# Ouijit zsh integration — .zshrc stage. We own this file so we can run after
# the user's rc. Source the user .zshrc, then restore their ZDOTDIR.
if [ -r "$_OUIJIT_USER_ZDOTDIR/.zshrc" ]; then
  ZDOTDIR="$_OUIJIT_USER_ZDOTDIR"
  . "$_OUIJIT_USER_ZDOTDIR/.zshrc"
fi
if [ -n "$OUIJIT_ZSH_ZDOTDIR" ]; then
  ZDOTDIR="$OUIJIT_ZSH_ZDOTDIR"
else
  unset ZDOTDIR
fi
unset _OUIJIT_ZSH_HOME _OUIJIT_USER_ZDOTDIR

# Registered after the user rc, which may reassign precmd_functions. The
# exit-code hook goes first so $? is still the user command's.
precmd_functions=(_ouijit_emit_exit_code $precmd_functions _ouijit_run_startup_command)

# Under a filesystem sandbox the user's history file is denied. Point HISTFILE
# at /dev/null AFTER the user rc (which may set it) so zsh never tries to lock
# a file it cannot write — otherwise it prints "locking failed" at every
# prompt. Gated so ordinary (non-sandboxed) terminals keep their history.
if [ -n "$OUIJIT_SANDBOX_NO_HISTORY" ]; then
  HISTFILE=/dev/null
  SAVEHIST=0
fi
