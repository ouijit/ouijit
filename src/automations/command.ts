import { spawn, type ChildProcess } from 'node:child_process';
import { issueToken, revokeToken } from '../apiAuth';
import { sandboxForCommand } from '../sandbox/agentAccess';
import { hostEnv, ouijitSessionEnv, sandboxLaunch } from '../sessionEnv';
import type { AutomationDefinition } from './definition';
import { sandboxSpec, startIn } from './service';

export const OUTPUT_KEPT = 64 * 1024;

export interface CommandResult {
  /** Null when a signal ended it. */
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  /** stdout and stderr as they came. */
  output: string;
}

const tail = (text: string) => (text.length > OUTPUT_KEPT ? text.slice(text.length - OUTPUT_KEPT) : text);

/** A run's command, where and as its agent would run: the same folder, sandbox and CLI access. */
export async function runCommand(
  def: AutomationDefinition,
  runId: string,
  extra: Record<string, string>,
  started: (child: ChildProcess) => void,
): Promise<CommandResult> {
  const spec = await sandboxSpec(def);
  const sandbox = spec && sandboxForCommand(spec, def.command!);
  const base = await hostEnv(sandbox);
  const token = issueToken(runId, sandbox ? 'sandbox' : 'host');
  try {
    const env = { ...base, ...ouijitSessionEnv(runId, token, base), ...extra };
    const cwd = startIn(def);
    const { launch, cwd: where } = await sandboxLaunch(
      { file: '/bin/sh', args: ['-c', def.command!], env },
      { sandbox, projectPath: def.project ?? cwd, cwd },
    );
    return await new Promise<CommandResult>((resolve, reject) => {
      // Its own process group, so stopping the run ends what the command started too.
      const child = spawn(launch.file, launch.args, {
        cwd: where,
        env: launch.env,
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: true,
      });
      started(child);
      let stdout = '';
      let output = '';
      child.stdout.on('data', (chunk: Buffer) => {
        stdout = tail(stdout + chunk.toString());
        output = tail(output + chunk.toString());
      });
      child.stderr.on('data', (chunk: Buffer) => {
        output = tail(output + chunk.toString());
      });
      child.on('error', reject);
      child.on('close', (code, signal) => resolve({ code, signal, stdout, output }));
    });
  } finally {
    revokeToken(runId);
  }
}

export function stopCommand(child: ChildProcess): void {
  if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
  try {
    process.kill(-child.pid, 'SIGTERM');
  } catch {
    child.kill('SIGTERM');
  }
}

export function lastLine(text: string): string {
  const lines = text.split('\n').filter((line) => line.trim());
  return (lines.at(-1) ?? '').trim().slice(0, 200);
}
