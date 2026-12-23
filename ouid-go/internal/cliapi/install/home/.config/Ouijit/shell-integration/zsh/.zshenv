# Ouijit zsh integration — ZDOTDIR bootstrap (.zshenv stage).
# Sources the user .zshenv, loads PATH fix, then keeps ZDOTDIR pointed at our
# dir so zsh sources our .zshrc next (it sources the user .zshrc in turn).
_OUIJIT_ZSH_HOME="$ZDOTDIR"
ZDOTDIR="$OUIJIT_ZSH_ZDOTDIR"
[ -z "$ZDOTDIR" ] && unset ZDOTDIR

# Source user .zshenv (only if readable — a sandbox may deny it, and
# sourcing a denied file errors loudly instead of being skipped).
if [ -r "${ZDOTDIR:-$HOME}/.zshenv" ]; then
  . "${ZDOTDIR:-$HOME}/.zshenv"
fi

# Remember where the user's .zshrc lives (their .zshenv may set ZDOTDIR).
_OUIJIT_USER_ZDOTDIR="${ZDOTDIR:-$HOME}"

# For interactive shells, load PATH fix
if [[ -o interactive ]]; then
  . "$OUIJIT_SHELL_INTEGRATION_DIR/ouijit-zsh-integration.zsh"
fi

# Back to our dir so zsh sources our .zshrc next.
ZDOTDIR="$_OUIJIT_ZSH_HOME"
