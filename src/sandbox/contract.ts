/**
 * The `ouijit` command, where every session finds it. A sandbox that may run
 * this and reach the API port reaches Ouijit, so it never moves and needs
 * nothing beside it; anything else of Ouijit's may move with any update.
 */
export const SANDBOX_COMMAND_DIR = '~/.config/Ouijit/bin';
export const SANDBOX_COMMAND = `${SANDBOX_COMMAND_DIR}/ouijit`;

export const SANDBOX_COMMAND_DIR_VARIABLE = 'OUIJIT_SANDBOX_CLI_DIR';
export const SANDBOX_PORT_VARIABLE = 'OUIJIT_SANDBOX_HOOK_PORT';

/** What any sandbox must allow, as the docs and the agents' reference state it. */
export const SANDBOX_CONTRACT = `A sandbox must allow running ${SANDBOX_COMMAND}, in the folder $${SANDBOX_COMMAND_DIR_VARIABLE} names, reading the file $OUIJIT_API_TOKEN_FILE names, and connecting to 127.0.0.1 on $${SANDBOX_PORT_VARIABLE}.`;
