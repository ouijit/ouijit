/** How much of a run the agent that asked for it gets back. */
export const ASK_OUTPUT_LINES = 100;

/**
 * Nobody is there to press a key for a pager, so `gh api` or `git log` would
 * wait forever. An editor still waits: turning it off would change the command.
 */
export const NO_PAGER = { PAGER: 'cat', GH_PAGER: 'cat', GIT_PAGER: 'cat' };

export function outputTail(output: string): string {
  return output.split('\n').slice(-ASK_OUTPUT_LINES).join('\n').trimEnd();
}
