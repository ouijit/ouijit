/**
 * Every agent Ouijit knows by name, and what the rest of the app needs to know
 * about each. Anything that lists agents reads them from here, in this order.
 *
 * Leaf module: no imports. The renderer and the CLI bundle it, and
 * `scripts/agents.mjs` loads this one file into plain Node scripts.
 */

export interface NamedAgent {
  label: string;
  /** Its binary, and so the name of the wrapper Ouijit puts ahead of it on PATH. */
  command: string;
  /** Where to get it, for the warning that no agent is installed. */
  site: string | null;
  /** What the hook dialogs suggest where this agent is installed and no earlier one with examples is. */
  hookExamples: { prompt: (text: string) => string; continue: string } | null;
  /** Slash commands only its own terminal UI has. In a chat, one neither here nor in the chat's menu is a message. */
  terminalOnlyCommands: readonly string[];
  /** Null where a chat cannot manage its MCP servers. */
  mcp: {
    /** Where it keeps a server, as the form says before the user adds one. */
    savedIn: { user: string; project: string };
    /** Whether approving a project's server trusts the whole project, rather than that server. */
    trustsWholeProject: boolean;
  } | null;
  /**
   * How it writes a lens. Null for an agent that cannot do all three of:
   *
   *   isolation  The repository's own configuration must not load. A headless
   *              run in a worktree otherwise executes whatever hooks, plugins
   *              and MCP servers that repository carries, which is a diff being
   *              read turning into code being run.
   *   no tools   A headless run cannot answer an approval prompt, so a tool
   *              call is where one stalls.
   *   schema     The CLI holds the model to the shape. Recovering JSON from
   *              prose is a guess, not a contract.
   */
  lens: LensPreset | null;
  sandbox: {
    /** Its nono pack, shipped so the first launch needs no network. */
    pack: string;
    /**
     * Whether every sandbox gets what the pack grants, whichever agent runs in
     * it. False for a pack that grants what the other agents should not reach.
     */
    inSharedProfile: boolean;
    /** The origins that pack lets it open. nono keeps only one parent's, so the profile lists them itself. */
    openOrigins: readonly string[];
    /** Folders under home the pack grants and a first run makes: nono skips a grant for one not there yet. */
    firstRunFolders?: readonly string[];
  };
}

export interface LensPreset {
  label: string;
  args: readonly string[];
  /**
   * `inline` writes the schema onto the command line and reads the object out of
   * a JSON envelope on stdout; `file` writes it to a temporary file and reads
   * the object out of a second file the agent is told to write; `tool` loads an
   * extension whose one tool takes the schema as its parameters and writes what
   * it is called with to a file.
   */
  schemaVia: 'inline' | 'file' | 'tool';
}

export const NAMED_AGENTS = {
  claude: {
    label: 'Claude Code',
    command: 'claude',
    site: 'claude.com/claude-code',
    hookExamples: { prompt: (text) => `claude "${text}"`, continue: 'claude -c' },
    terminalOnlyCommands: [
      'login',
      'logout',
      'config',
      'doctor',
      'terminal-setup',
      'vim',
      'ide',
      'permissions',
      'status',
      'statusline',
      'memory',
      'resume',
      'export',
      'theme',
      'mcp',
      'agents',
      'hooks',
      'bug',
      'upgrade',
      'usage',
      'cost',
      'add-dir',
      'privacy-settings',
      'release-notes',
      'exit',
    ],
    mcp: {
      savedIn: { user: 'Saved in your Claude Code settings.', project: 'Saved to .mcp.json in this folder.' },
      trustsWholeProject: false,
    },
    lens: {
      label: 'Claude Code',
      // `-p` reads the prompt from stdin, `--safe-mode` loads none of the
      // repository's hooks, skills, plugins, MCP servers or CLAUDE.md,
      // `--tools ""` leaves nothing to call, and `--output-format json`
      // carries the reply back under `structured_output`.
      args: ['-p', '--safe-mode', '--tools', '', '--output-format', 'json'],
      schemaVia: 'inline',
    },
    sandbox: {
      pack: 'nolabs-ai/claude',
      inSharedProfile: true,
      openOrigins: [
        'https://claude.ai',
        'https://claude.com',
        'https://api.anthropic.com',
        'https://platform.claude.com',
      ],
    },
  },
  codex: {
    label: 'Codex',
    command: 'codex',
    site: null,
    hookExamples: null,
    terminalOnlyCommands: ['login', 'logout', 'status', 'approvals', 'diff', 'mention', 'resume', 'quit', 'exit'],
    mcp: {
      savedIn: { user: 'Saved in ~/.codex/config.toml.', project: 'Saved to .codex/config.toml in this folder.' },
      trustsWholeProject: true,
    },
    lens: {
      label: 'Codex',
      // `exec -` reads the prompt from stdin, `--ignore-user-config` and
      // `--ignore-rules` drop the config and execpolicy files, `--ephemeral`
      // leaves no session behind, and `-s read-only` is the sandbox. `-o`
      // writes the final message to a file: stdout is a banner and a log.
      args: [
        'exec',
        '-',
        '--ephemeral',
        '--ignore-user-config',
        '--ignore-rules',
        '--skip-git-repo-check',
        '-s',
        'read-only',
      ],
      schemaVia: 'file',
    },
    sandbox: { pack: 'nolabs-ai/codex', inSharedProfile: true, openOrigins: ['https://auth.openai.com'] },
  },
  pi: {
    label: 'Pi',
    command: 'pi',
    site: 'pi.dev',
    hookExamples: null,
    terminalOnlyCommands: [
      'login',
      'logout',
      'settings',
      'hotkeys',
      'resume',
      'session',
      'tree',
      'export',
      'share',
      'quit',
    ],
    mcp: {
      savedIn: { user: 'Saved in ~/.pi/agent/mcp.json.', project: 'Saved to .pi/mcp.json in this folder.' },
      trustsWholeProject: true,
    },
    lens: {
      label: 'pi',
      // It has no schema flag. `-p` reads the prompt from stdin, the `--no-*`
      // flags drop the repository's extensions, skills, templates, themes and
      // AGENTS.md, `--no-approve` ignores its `.pi/`, and `--tools` leaves only
      // the extension's tool, whose arguments pi checks against the schema
      // before running it and hands back to the model when they fail.
      args: [
        '-p',
        '--mode',
        'json',
        '--no-session',
        '--offline',
        '--no-extensions',
        '--no-skills',
        '--no-prompt-templates',
        '--no-context-files',
        '--no-themes',
        '--no-approve',
        '--tools',
        'submit',
        '--system-prompt',
        'Answer by calling submit once.',
      ],
      schemaVia: 'tool',
    },
    sandbox: {
      pack: 'nolabs-ai/pi',
      inSharedProfile: true,
      openOrigins: ['https://auth.openai.com', 'https://claude.ai', 'https://github.com'],
    },
  },
  opencode: {
    label: 'opencode',
    command: 'opencode',
    site: 'opencode.ai',
    hookExamples: { prompt: (text) => `opencode --prompt "${text}"`, continue: 'opencode -c' },
    terminalOnlyCommands: ['themes', 'editor', 'sessions', 'share', 'unshare', 'exit'],
    mcp: {
      savedIn: { user: 'Saved in your opencode config.', project: 'Saved to opencode.json in this folder.' },
      trustsWholeProject: false,
    },
    lens: null,
    sandbox: {
      pack: 'nolabs-ai/opencode',
      inSharedProfile: true,
      openOrigins: ['https://auth.openai.com', 'https://claude.ai', 'https://github.com'],
    },
  },
  antigravity: {
    label: 'Antigravity',
    command: 'agy',
    site: 'antigravity.google',
    hookExamples: { prompt: (text) => `agy -i "${text}"`, continue: 'agy -c' },
    terminalOnlyCommands: [
      'config',
      'settings',
      'diff',
      'exit',
      'quit',
      'fork',
      'branch',
      'help',
      'mcp',
      'permissions',
      'plugin',
      'plugins',
      'resume',
      'switch',
      'conversation',
      'rewind',
      'undo',
      'add-dir',
      'agents',
      'artifact',
      'detach',
      'hooks',
      'open',
      'skills',
      'tasks',
      'projects',
      'remote-control',
      'changelog',
      'context',
      'copy',
      'credits',
      'feedback',
      'keybindings',
      'logout',
      'rename',
      'statusline',
      'theme',
      'title',
      'voice',
    ],
    mcp: null,
    // It has `--json-schema`, but no flag that keeps the repository's hooks, plugins and MCP servers from loading.
    lens: null,
    sandbox: {
      // It grants reading all of ~/.gemini, where Gemini CLI keeps its login.
      pack: 'nolabs-ai/antigravity',
      inSharedProfile: false,
      // nono takes the shared profile's origins over those of one layered on, so its user signs in on the host.
      openOrigins: [],
      firstRunFolders: ['.gemini/antigravity-cli', '.gemini/config/projects'],
    },
  },
} satisfies Record<string, NamedAgent>;

export type NamedAgentId = keyof typeof NAMED_AGENTS;

export const NAMED_AGENT_IDS = Object.keys(NAMED_AGENTS) as NamedAgentId[];

/** The named agents, and `acp`: any other agent, run by a command the user gives. */
export type ChatAgentId = NamedAgentId | 'acp';

export const CHAT_AGENT_IDS: readonly ChatAgentId[] = [...NAMED_AGENT_IDS, 'acp'];

export function isChatAgentId(value: unknown): value is ChatAgentId {
  return typeof value === 'string' && (CHAT_AGENT_IDS as readonly string[]).includes(value);
}

/** Undefined for `acp`, which is whatever the user's command starts. */
export function namedAgent(id: ChatAgentId): NamedAgent | undefined {
  return id === 'acp' ? undefined : NAMED_AGENTS[id];
}
