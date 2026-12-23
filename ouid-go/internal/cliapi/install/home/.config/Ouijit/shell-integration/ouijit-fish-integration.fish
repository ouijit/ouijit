# Ouijit fish integration — keeps the wrapper dir first in PATH and emits
# OSC 133;D after each command. Sourced via `fish -C`, which runs AFTER
# config.fish, so this re-prepends the wrapper dir after the user's own PATH
# edits (fish_add_path / fish_user_paths).
if set -q OUIJIT_WRAPPER_DIR
    set -l cleaned
    for dir in $PATH
        test "$dir" != "$OUIJIT_WRAPPER_DIR"; and set -a cleaned $dir
    end
    set -gx PATH $OUIJIT_WRAPPER_DIR $cleaned
end

# Emit OSC 133;D;<exit_code> after each command so the renderer can detect
# the prior command's exit code without the PTY exiting. fish_postexec only
# fires after a command actually runs, so (unlike zsh/bash) no first-prompt
# guard is needed. Capture $status first — printf would otherwise clobber it.
function _ouijit_emit_exit_code --on-event fish_postexec
    set -l code $status
    printf "\033]133;D;%d\007" $code
end

# Run the startup command before the first prompt. fish gives a job the
# terminal only under job control and outside an event handler, so it runs
# here under full job control: Ctrl-Z then fg resumes it. It is POSIX sh, so
# sh runs it. Erased before it runs so a fish it starts does not run it again.
if set -q OUIJIT_STARTUP_COMMAND
    set -l command $OUIJIT_STARTUP_COMMAND
    set -e OUIJIT_STARTUP_COMMAND
    set -l mode interactive
    status is-full-job-control; and set mode full
    status is-no-job-control; and set mode none
    status job-control full
    /bin/sh -c $command
    set -l code $status
    status job-control $mode
    printf "\033]133;D;%d\007" $code
end
