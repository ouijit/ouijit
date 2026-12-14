import {
  binaryVersion,
  compareVersions,
  probeAgentBinary,
  resolveAgentBinary,
  UNSEEN,
  runStatus,
  shellWord,
} from '../../binaries';
import type { AgentClient, AgentDriver } from '../../driver';
import { ClaudeSession } from './session';

/** The Agent SDK this build ships needs a CLI at least this new for `canUseTool` and session state events. */
const CLAUDE_MIN_VERSION = '2.1.200';
/** Older ones leave a turn hanging when the permission mode changes after one of its tools ran. */
const CLAUDE_MODE_MID_TURN_VERSION = '2.1.326';

/** `claude auth status` prints JSON with `loggedIn`, and exits 1 when that is false. */
async function claudeLogin(binary: string): Promise<{ loggedIn?: boolean; login: string }> {
  const status = await runStatus(binary, ['auth', 'status']);
  let loggedIn: boolean | undefined;
  try {
    const parsed = JSON.parse(status?.out ?? '') as { loggedIn?: unknown };
    if (typeof parsed.loggedIn === 'boolean') loggedIn = parsed.loggedIn;
  } catch {
    // an older CLI, with no auth command
  }
  return { ...(loggedIn !== undefined && { loggedIn }), login: `${shellWord(binary)} auth login` };
}

export function claudeDriver(client: AgentClient): AgentDriver {
  return {
    id: 'claude',
    label: 'Claude Code',

    oneShot(prompt) {
      const binary = resolveAgentBinary('claude', client);
      if (!binary) return null;
      const args = ['-p', '--model', 'haiku', '--tools', '', '--no-session-persistence', '--disable-slash-commands'];
      return { command: binary, args: [...args, '--strict-mcp-config', prompt] };
    },

    async probe() {
      const binary = probeAgentBinary('claude', client);
      if (!binary)
        return { installed: false, problem: 'Claude Code is not installed. Install it from claude.com/claude-code.' };
      if (binary === UNSEEN) return { installed: true };
      const version = await binaryVersion(binary);
      if (version && compareVersions(version, CLAUDE_MIN_VERSION) < 0) {
        return {
          installed: true,
          version,
          problem: `Chat needs Claude Code ${CLAUDE_MIN_VERSION} or newer; ${version} is installed.`,
        };
      }
      return { installed: true, version, ...(await claudeLogin(binary)) };
    },

    async start(context) {
      const binary = resolveAgentBinary('claude', client);
      if (!binary) throw new Error('Claude Code is not installed');
      const session = new ClaudeSession(context, binary);
      const version = await binaryVersion(binary);
      session.modeMidTurn = !!version && compareVersions(version, CLAUDE_MODE_MID_TURN_VERSION) >= 0;
      await session.open();
      return session;
    },
  };
}
