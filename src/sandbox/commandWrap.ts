import { typedPush } from '../ipc/helpers';
import { CommandCredential } from '../sessionCredential';
import { getSessionSpawnContext } from '../sessions';
import { getSandboxProvider } from './registry';
import { resolveSandbox } from './resolve';
import type { SandboxBackendId, SandboxLaunch } from './types';

export interface WrappedCommand extends SandboxLaunch {
  cwd: string;
  /** The command's own sandbox-scoped API token; handing it back ends the run. */
  token: string;
}

/**
 * Wraps one command from a host terminal or chat in a sandbox, with the grants that
 * terminal's task would get. The caller runs the result.
 */
export async function wrapCommand(
  ptyId: string,
  backend: SandboxBackendId,
  argv: string[],
  cwd: string,
): Promise<WrappedCommand> {
  const context = getSessionSpawnContext(ptyId);
  if (!context) throw new Error('This terminal is not one Ouijit is running');
  if (!getSandboxProvider(backend)) throw new Error(`No sandbox called ${backend}`);
  const sandbox = (await resolveSandbox({ projectPath: context.projectPath, placement: backend }))!;
  const [file, ...args] = argv;

  const { projectPath, taskId, worktreePath } = context;
  const credential = new CommandCredential(ptyId, sandbox);
  try {
    const wrapped = await credential.launch({ file, args }, { projectPath, taskId, worktreePath, cwd });
    typedPush('terminal-sandbox', { ptyId, sandboxProvider: backend });
    return { ...wrapped.launch, cwd: wrapped.cwd, token: credential.token };
  } catch (error) {
    CommandCredential.revoke(ptyId, credential.token);
    throw error;
  }
}

export function releaseCommand(ptyId: string, token: string): void {
  if (!CommandCredential.revoke(ptyId, token)) return;
  typedPush('terminal-sandbox', { ptyId, sandboxProvider: getSessionSpawnContext(ptyId)?.sandbox?.provider });
}
