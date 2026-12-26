import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll } from 'vitest';
import { connectSocket, type Connection } from '../../../ouid/wire';
import { getOuidSocketPath, ouidSocketPathFor, setUserDataPath } from '../../../paths';

const repo = path.resolve(__dirname, '../../../..');
const bundle = path.join(repo, 'dist-ouid', 'ouid.cjs');

export interface OuidProcess {
  userData: string;
  child: ChildProcess;
  connection: Connection;
  exited: Promise<number | null>;
  stop(signal?: NodeJS.Signals): Promise<number | null>;
}

const started = new Map<string, ChildProcess[]>();

/** A terminal ends once its socket is gone, so none outlives the ouid that ran it, whatever state a failed test left. */
export function endTerminalsOf(userData: string): void {
  fs.rmSync(path.dirname(ouidSocketPathFor(userData)), { recursive: true, force: true });
}

// Hooks run last to first, and this one is registered first: by now a test file has shut down all it means to.
afterAll(async () => {
  for (const [userData, children] of started) {
    for (const child of children) {
      if (child.exitCode !== null || child.signalCode !== null) continue;
      const exited = new Promise((resolve) => child.once('exit', resolve));
      child.kill('SIGKILL');
      await exited;
    }
    endTerminalsOf(userData);
  }
});

/** An ouid of its own under a fresh user-data directory, and a client connected to it. */
export async function startOuid(
  userData: string,
  env: Record<string, string> = {},
  args: string[] = [],
  program = bundle,
): Promise<OuidProcess> {
  fs.mkdirSync(userData, { recursive: true });
  const child = spawn(process.execPath, [program, `--user-data=${userData}`, ...args], {
    env: { ...process.env, OUIJIT_E2E: '1', ...env },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  started.set(userData, [...(started.get(userData) ?? []), child]);
  let stderr = '';
  child.stderr?.on('data', (chunk) => (stderr += String(chunk)));
  const exited = new Promise<number | null>((resolve) => child.once('exit', (code) => resolve(code)));
  setUserDataPath(userData);
  const socket = getOuidSocketPath();
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      const connection = await connectSocket(socket, { timeoutMs: 2000 });
      return {
        userData,
        child,
        connection,
        exited,
        async stop(signal = 'SIGTERM') {
          connection.close();
          if (child.exitCode === null) child.kill(signal);
          return exited;
        },
      };
    } catch {
      if (child.exitCode !== null) throw new Error(`ouid exited: ${stderr}`);
      if (Date.now() > deadline) throw new Error(`ouid did not start: ${stderr}`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
}

/** End every terminal and chat an ouid runs, holders included, and wait for it to go. */
export async function shutDown(ouid: OuidProcess): Promise<void> {
  if (ouid.child.exitCode !== null) return;
  await ouid.connection.invoke('ouid:shutdown', []).catch(() => undefined);
  await Promise.race([ouid.exited, new Promise((resolve) => setTimeout(resolve, 5000))]);
  if (ouid.child.exitCode === null) ouid.child.kill('SIGKILL');
}

/** A directory removed once the file's tests are done, after the hooks registered after it. */
export function tmpDir(prefix: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Collect what a terminal prints, from the pushes a client receives. */
export function output(
  connection: Connection,
  ptyId: string,
): { text: () => string; waitFor: (needle: string) => Promise<void> } {
  let text = '';
  connection.onPush((channel, args) => {
    if (channel === `pty:data:${ptyId}`) text += String(args[0]);
  });
  return {
    text: () => text,
    async waitFor(needle) {
      const deadline = Date.now() + 30_000;
      while (!text.includes(needle)) {
        if (Date.now() > deadline) throw new Error(`never printed ${needle}; got ${JSON.stringify(text.slice(-500))}`);
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    },
  };
}

/** Run without a shell: on Linux, `pgrep -f` and `pkill -f` match a shell whose command line holds their pattern. */
export function pids(pattern: string): string {
  return spawnSync('pgrep', ['-f', '--', pattern], { encoding: 'utf8' }).stdout.trim();
}

export function signalAll(pattern: string, signal: 'TERM' | 'KILL'): void {
  spawnSync('pkill', [`-${signal}`, '-f', '--', pattern]);
}

/** A script that reports, for the pid it is given, the command that would resume it, signed as OSC 7577 lays out. */
export function writeResumeReporter(file: string, argv: string[]): void {
  const encoded = argv.map((arg) => Buffer.from(arg).toString('base64')).join(',');
  fs.writeFileSync(
    file,
    `body="pid=$1:time=$(date +%s):argv=${encoded}"
mac=$(printf '%s:%s' "$body" "$OSC7577_TOKEN" | shasum -a 256 | cut -d' ' -f1)
printf '\\033]7577;%s:mac=%s\\007' "$body" "$mac"
echo reported
`,
  );
}
