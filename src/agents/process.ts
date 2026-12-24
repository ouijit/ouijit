import { spawn as spawnChild } from 'node:child_process';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { PassThrough, type Readable, type Writable } from 'node:stream';

/**
 * A running agent process with piped stdio. Shaped like the Claude Agent SDK's
 * `SpawnedProcess`, so the same object serves every driver, and a cassette can
 * stand in for it in tests.
 */
export interface AgentProcess {
  stdin: Writable;
  stdout: Readable;
  stderr?: Readable;
  readonly killed: boolean;
  readonly exitCode: number | null;
  kill(signal: NodeJS.Signals): boolean;
  on(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): void;
  on(event: 'error', listener: (error: Error) => void): void;
  once(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): void;
  once(event: 'error', listener: (error: Error) => void): void;
  off(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): void;
  off(event: 'error', listener: (error: Error) => void): void;
}

export interface AgentSpawn {
  command: string;
  args: string[];
  /** Merged over the session env the host built. */
  env?: Record<string, string | undefined>;
  cwd?: string;
}

/**
 * Processes that have exited. One a signal killed never gets an exit code, so
 * `exitCode` alone cannot say it is gone, and its 'exit' has already fired.
 */
const ended = new WeakSet<AgentProcess>();
const hasEnded = (proc: AgentProcess) => proc.exitCode !== null || ended.has(proc);

/**
 * A test run's agents are stand-ins it writes under a temporary folder. One
 * that would start anything else, such as the user's own Claude Code because a
 * setting was lost on the way, fails instead.
 */
function refuseRealAgentInTests(file: string, args: string[]): void {
  if (process.env.OUIJIT_E2E !== '1' || process.env.OUIJIT_E2E_CHAT_RECORD === '1') return;
  const dash = args.indexOf('--');
  const command = dash === -1 ? file : (args[dash + 1] ?? file);
  const real = (p: string) => {
    try {
      return fs.realpathSync(p);
    } catch {
      return path.resolve(p);
    }
  };
  const allowed = [os.tmpdir(), '/tmp', process.env.OUIJIT_E2E_RUN_DIR].flatMap((dir) => (dir ? [real(dir)] : []));
  const resolved = real(command);
  if (!allowed.some((dir) => resolved.startsWith(dir + path.sep)))
    throw new Error(`A test run would start the agent at ${resolved}; its stand-in is missing`);
}

/** A plain host spawn, after the caller has sandboxed the launch. */
export function spawnAgentProcess(
  file: string,
  args: string[],
  cwd: string,
  env: Record<string, string>,
): AgentProcess {
  refuseRealAgentInTests(file, args);
  const child = spawnChild(file, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
  // A write after the agent has exited fails with EPIPE, and unheard it crashes the process. The exit
  // itself is what the drivers act on, and they hear it from 'exit'.
  child.stdin.on('error', () => {});
  const proc: AgentProcess = {
    stdin: child.stdin,
    stdout: child.stdout,
    stderr: child.stderr,
    get killed() {
      return child.killed;
    },
    get exitCode() {
      return child.exitCode;
    },
    // Detached, so the agent leads its own process group, and a kill takes its
    // tool subprocesses (dev servers, test runners) with it.
    kill(signal) {
      if (child.pid == null) return false;
      try {
        process.kill(-child.pid, signal);
        return true;
      } catch {
        return child.kill(signal);
      }
    },
    on: child.on.bind(child) as AgentProcess['on'],
    once: child.once.bind(child) as AgentProcess['once'],
    off: child.off.bind(child) as AgentProcess['off'],
  };
  child.once('exit', () => ended.add(proc));
  return proc;
}

/**
 * Split a stream into lines on LF alone. `readline` also breaks on U+2028 and
 * U+2029, which JSON allows unescaped inside strings, so it would cut a JSON
 * line in two.
 */
export function onLines(stream: Readable, handle: (line: string) => void): () => void {
  let buffer = '';
  const onData = (chunk: Buffer | string) => {
    buffer += chunk.toString();
    let newline = buffer.indexOf('\n');
    while (newline !== -1) {
      const line = buffer.slice(0, newline).replace(/\r$/, '');
      buffer = buffer.slice(newline + 1);
      if (line.trim()) handle(line);
      newline = buffer.indexOf('\n');
    }
  };
  const onEnd = () => {
    if (buffer.trim()) handle(buffer);
    buffer = '';
  };
  stream.on('data', onData);
  stream.on('end', onEnd);
  return () => {
    stream.off('data', onData);
    stream.off('end', onEnd);
  };
}

/** Keep the last few KB of stderr, for the error shown when an agent dies on start. */
export function stderrTail(proc: AgentProcess, limit = 4096): () => string {
  let tail = '';
  proc.stderr?.on('data', (chunk: Buffer | string) => {
    tail = (tail + chunk.toString()).slice(-limit);
  });
  return () => tail.trim();
}

/** The stderr tail once the stream has closed, waiting at most `waitMs` for a process that holds it open. */
export function lastWords(proc: AgentProcess, waitMs = 500): () => Promise<string> {
  const tail = stderrTail(proc);
  const closed = new Promise<void>((resolve) => {
    if (!proc.stderr) return resolve();
    proc.stderr.once('end', resolve).once('close', resolve);
  });
  return async () => {
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([closed, new Promise((resolve) => (timer = setTimeout(resolve, waitMs)))]);
    clearTimeout(timer);
    return tail();
  };
}

export function exited(proc: AgentProcess): Promise<number | null> {
  if (hasEnded(proc)) return Promise.resolve(proc.exitCode);
  return new Promise((resolve) => proc.once('exit', (code) => resolve(code)));
}

export async function terminate(proc: AgentProcess, graceMs = 3000): Promise<void> {
  if (hasEnded(proc)) return;
  const done = exited(proc);
  proc.kill('SIGTERM');
  const timer = setTimeout(() => proc.kill('SIGKILL'), graceMs);
  await done;
  clearTimeout(timer);
}

/**
 * A process available now that is spawned later. The Claude Agent SDK's spawn
 * hook is synchronous, while a sandboxed launch is resolved asynchronously, so
 * the SDK is handed this and the real process is wired in once it exists.
 */
export function deferredProcess(spawning: Promise<AgentProcess>): AgentProcess {
  const events = new EventEmitter();
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  let real: AgentProcess | null = null;
  let killed = false;
  let exitCode: number | null = null;
  let queuedSignal: NodeJS.Signals | null = null;

  spawning.then(
    (proc) => {
      real = proc;
      stdin.pipe(proc.stdin);
      proc.stdout.pipe(stdout);
      proc.stderr?.pipe(stderr);
      proc.on('error', (error) => events.emit('error', error));
      // A child's 'exit' can come before what it wrote last has been read; the streams end once it has.
      const read = Promise.all(
        [proc.stdout, proc.stderr].map(
          (stream) =>
            stream &&
            !stream.readableEnded &&
            new Promise((resolve) => stream.once('end', resolve).once('close', resolve)),
        ),
      );
      proc.once('exit', (code, signal) => {
        let timer: NodeJS.Timeout | undefined;
        // Bounded, as a process it started can hold its streams open after it has gone.
        void Promise.race([read, new Promise((resolve) => (timer = setTimeout(resolve, 500)))]).then(() => {
          clearTimeout(timer);
          exitCode = code ?? (signal ? 1 : 0);
          if (!stdout.writableEnded) stdout.end();
          if (!stderr.writableEnded) stderr.end();
          events.emit('exit', code, signal);
        });
      });
      if (queuedSignal) proc.kill(queuedSignal);
    },
    (error: unknown) => {
      exitCode = 1;
      const failure = error instanceof Error ? error : new Error(String(error));
      stderr.end(failure.message);
      stdout.end();
      events.emit('error', failure);
      events.emit('exit', 1, null);
    },
  );

  return {
    stdin,
    stdout,
    stderr,
    get killed() {
      return killed;
    },
    get exitCode() {
      return exitCode;
    },
    kill(signal) {
      killed = true;
      if (real) return real.kill(signal);
      queuedSignal = signal;
      return true;
    },
    on: events.on.bind(events) as AgentProcess['on'],
    once: events.once.bind(events) as AgentProcess['once'],
    off: events.off.bind(events) as AgentProcess['off'],
  };
}
