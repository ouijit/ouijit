import { issueCommandToken, revokeCommandToken } from '../apiAuth';
import { getApiPort } from '../apiPort';
import { typedPush } from '../ipc/helpers';
import { getSessionSpawnContext } from '../sessions';
import { getSandboxProvider } from './registry';
import { shellJoin } from '../utils/shellQuote';
import { sandboxForCommand } from './agentAccess';
import { resolveSandbox } from './resolve';
import type { SandboxBackendId, SandboxLaunch } from './types';

export interface WrappedCommand extends SandboxLaunch {
  cwd: string;
  /** The command's own sandbox-scoped API token; handing it back ends the run. */
  token: string;
}

/**
 * Wraps one command from a host terminal or chat in a sandbox, with the grants that
 * terminal's task would get. The caller runs the result and must not pass it
 * the terminal's own token: that one is host-scoped.
 */
export async function wrapCommand(
  ptyId: string,
  backend: SandboxBackendId,
  argv: string[],
  cwd: string,
): Promise<WrappedCommand> {
  const context = getSessionSpawnContext(ptyId);
  if (!context) throw new Error('This terminal is not one Ouijit is running');
  const provider = getSandboxProvider(backend);
  if (!provider) throw new Error(`No sandbox called ${backend}`);
  const resolved = (await resolveSandbox({ projectPath: context.projectPath, placement: backend }))!;
  const sandbox = sandboxForCommand(resolved, shellJoin(argv));
  const [file, ...args] = argv;

  const spawn = {
    projectPath: context.projectPath,
    taskId: context.taskId,
    worktreePath: context.worktreePath,
    settings: sandbox.settings,
    agents: sandbox.agents,
    apiPort: getApiPort(),
  };
  const prepared = await provider.prepare({ ...spawn, cwd });
  const token = issueCommandToken(ptyId, sandbox);
  const env = { ...prepared.env, OUIJIT_API_TOKEN: token };
  const wrapped = await provider.wrapLaunch({ file, args, env }, { ...spawn, cwd: prepared.cwd });
  typedPush('terminal-sandbox', { ptyId, sandboxProvider: backend });
  return { ...wrapped, cwd: prepared.cwd, token };
}

export function releaseCommand(ptyId: string, token: string): void {
  if (!revokeCommandToken(ptyId, token)) return;
  typedPush('terminal-sandbox', { ptyId, sandboxProvider: getSessionSpawnContext(ptyId)?.sandbox?.provider });
}
