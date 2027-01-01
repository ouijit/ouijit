/**
 * The `ouijit` command, where every session finds it. A sandbox that may run
 * this, read its session's credential and reach the API port reaches Ouijit, so
 * it never moves and needs nothing else beside it; anything else of Ouijit's may move with any update.
 */
export const SANDBOX_COMMAND_DIR = '~/.config/Ouijit/bin';
export const SANDBOX_COMMAND = `${SANDBOX_COMMAND_DIR}/ouijit`;

export const SANDBOX_COMMAND_DIR_VARIABLE = 'OUIJIT_SANDBOX_CLI_DIR';
export const SANDBOX_PORT_VARIABLE = 'OUIJIT_SANDBOX_HOOK_PORT';

/** Names the file a session's requests to Ouijit are authorized from. */
export const CREDENTIAL_FILE_VARIABLE = 'OUIJIT_CREDENTIAL_FILE';

/** What a session is given for itself alone, and another started from it is not. */
export const SESSION_ONLY_VARIABLES = new Set([CREDENTIAL_FILE_VARIABLE, 'OUIJIT_API_TOKEN', 'OSC7577_TOKEN']);

/** What any sandbox must allow, as the docs and the agents' reference state it. */
export const SANDBOX_CONTRACT = `A sandbox must allow running ${SANDBOX_COMMAND}, in the folder $${SANDBOX_COMMAND_DIR_VARIABLE} names, reading the file $${CREDENTIAL_FILE_VARIABLE} names, and connecting to 127.0.0.1 on $${SANDBOX_PORT_VARIABLE}.`;
