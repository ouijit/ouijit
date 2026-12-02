import { execFile } from 'node:child_process';
import type { DriverContext } from './driver';
import { exited } from './process';

/**
 * One of an agent's own config commands, such as `claude mcp add`, run where
 * the session runs, in its sandbox if it has one. Rejects with what it printed.
 */
export async function runAgentCommand(
  spawn: DriverContext['spawn'],
  command: string,
  args: string[],
  cwd: string,
): Promise<string> {
  const proc = await spawn({ command, args, cwd });
  const timer = setTimeout(() => proc.kill('SIGTERM'), 30_000);
  let out = '';
  let err = '';
  proc.stdout.on('data', (chunk: Buffer) => (out += chunk.toString()));
  proc.stderr?.on('data', (chunk: Buffer) => (err += chunk.toString()));
  const ended = new Promise((resolve) => proc.stdout.once('end', resolve));
  const [code] = await Promise.all([exited(proc), ended]).finally(() => clearTimeout(timer));
  if (code !== 0) throw new Error(err.trim() || out.trim() || `${command} exited (code ${code ?? 'signal'})`);
  return out;
}

/** A command that opens the browser and waits on it, which only the host can do. */
export function runOnHost(binary: string, args: string[], cwd: string, timeout: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(binary, args, { cwd, timeout, maxBuffer: 1 << 20 }, (error, stdout, stderr) => {
      if (error) reject(new Error(stderr.trim() || stdout.trim() || error.message));
      else resolve(stdout);
    });
  });
}
