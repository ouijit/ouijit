// The Claude chats the Blood ouid hosts: the Agent SDK driver of `src/agents/drivers/claude`,
// behind a line protocol on stdin and stdout that BOUNDARY.md lays out. One helper serves every
// Claude chat, so a recording's processes are replayed in the order they were spawned.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as readline from 'node:readline';
import { claudeDriver } from '../../src/agents/drivers/claude';
import { spawnAgentProcess, type AgentSpawn } from '../../src/agents/process';
import type { AgentDriver, DriverSession, DriverSink } from '../../src/agents/driver';
import type { ChatAnswer } from '../../src/agents/model';
import { loadCassettes, replayingSpawn } from '../../src/chat/cassette';

type Incoming =
  | { t: 'start'; chat: string; context: StartContext; env: Record<string, string> }
  | { t: 'call'; chat: string; id: number; method: string; args: unknown[] }
  | { t: 'answer'; chat: string; ask: number; answer: ChatAnswer }
  | { t: 'wrapped'; id: number; file: string; args: string[]; env: Record<string, string>; error?: string };

interface Wrapped {
  file: string;
  args: string[];
  env: Record<string, string>;
}

interface StartContext {
  cwd: string;
  projectPath: string;
  sessionId: string;
  resume: { agentSessionId: string; fork: boolean } | null;
  mode?: string;
  instructions: string;
  preferences: { piApprovals: boolean; acpCommand: string };
}

// HOME is ouid's own, inherited: os.homedir() would fall back to the account's real home.
const home = process.env.HOME;
if (!home) {
  process.stderr.write('claude-helper: no HOME from ouid\n');
  process.exit(1);
}
const driver: AgentDriver = claudeDriver({
  name: 'ouijit',
  title: 'Ouijit',
  instructionsTag: 'ouijit-cli-reference',
  wrapperBinDir: () => path.join(home, '.config', 'Ouijit', 'bin'),
  dataDir: () => path.join(home, '.config', 'Ouijit'),
});

const sessions = new Map<string, DriverSession>();
const asks = new Map<number, (answer: ChatAnswer) => void>();
let nextAsk = 1;
const wraps = new Map<number, { resolve: (wrapped: Wrapped) => void; reject: (error: Error) => void }>();
let nextWrap = 1;

/** ouid puts the process in the chat's sandbox, or hands it back unchanged on the host. */
function wrap(chat: string, file: string, args: string[]): Promise<Wrapped> {
  return new Promise((resolve, reject) => {
    const id = nextWrap++;
    wraps.set(id, { resolve, reject });
    send({ t: 'wrap', chat, id, file, args });
  });
}

function send(message: Record<string, unknown>): void {
  process.stdout.write(JSON.stringify(message) + '\n');
}

/** What `OUIJIT_E2E_CHAT` names is replayed in place of every Claude process, as `src/chat/e2eAgent.ts` does. */
function chooseSpawn(): typeof spawnAgentProcess {
  const spec = process.env.OUIJIT_E2E_CHAT;
  if (!spec) return spawnAgentProcess;
  const cassettes = loadCassettes(path.dirname(spec), path.basename(spec));
  if (cassettes.length === 0) throw new Error(`No recording at ${spec}`);
  // The driver finds its binary on PATH and reads its version even though no process runs.
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-e2e-agent-'));
  fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\necho "${cassettes[0].version ?? '99.0.0'}"\n`, {
    mode: 0o755,
  });
  process.env.PATH = `${bin}${path.delimiter}${process.env.PATH ?? ''}`;
  process.env.CLAUDE_CONFIG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-e2e-claude-'));
  return replayingSpawn(cassettes, { paced: true });
}

const run = chooseSpawn();

function sinkFor(chat: string): DriverSink {
  const tell =
    (method: string) =>
    (...args: unknown[]) =>
      send({ t: 'sink', chat, method, args });
  return {
    node: tell('node'),
    append: tell('append'),
    remove: tell('remove'),
    read: tell('read'),
    session: tell('session'),
    history: tell('history'),
    reset: tell('reset'),
    log: tell('log'),
    relaunch: tell('relaunch'),
    ask: (request) =>
      new Promise<ChatAnswer>((resolve) => {
        const ask = nextAsk++;
        asks.set(ask, resolve);
        send({ t: 'ask', chat, ask, request });
      }),
  };
}

async function start(chat: string, context: StartContext, env: Record<string, string>): Promise<void> {
  try {
    const probe = await driver.probe();
    if (!probe.installed || probe.problem) throw new Error(probe.problem ?? 'Claude Code is not installed');
    if (probe.loggedIn === false) {
      send({ t: 'failed', chat, message: 'Claude Code is not logged in.', login: probe.login });
      return;
    }
    const session = await driver.start({
      ...context,
      sink: sinkFor(chat),
      spawn: async (spawn: AgentSpawn) => {
        const merged: Record<string, string> = { ...env };
        for (const [key, value] of Object.entries(spawn.env ?? {})) {
          if (value === undefined) delete merged[key];
          else merged[key] = value;
        }
        const wrapped = await wrap(chat, spawn.command, spawn.args);
        return run(wrapped.file, wrapped.args, spawn.cwd ?? context.cwd, { ...merged, ...wrapped.env });
      },
    });
    sessions.set(chat, session);
    send({
      t: 'started',
      chat,
      version: probe.version,
      capabilities: session.capabilities,
      modeMidTurn: !!session.modeMidTurn,
    });
  } catch (error) {
    send({ t: 'failed', chat, message: error instanceof Error ? error.message : String(error) });
  }
}

async function call(chat: string, id: number, method: string, args: unknown[]): Promise<void> {
  const session = sessions.get(chat);
  try {
    if (!session) throw new Error('The agent is not running');
    const fn = (session as unknown as Record<string, unknown>)[method];
    if (typeof fn !== 'function') throw new Error(`Claude Code cannot ${method}`);
    const value: unknown = await (fn as (...a: unknown[]) => Promise<unknown>).apply(session, args);
    if (method === 'close') sessions.delete(chat);
    send({ t: 'result', chat, id, value: value ?? null, capabilities: session.capabilities });
  } catch (error) {
    send({ t: 'result', chat, id, error: error instanceof Error ? error.message : String(error) });
  }
}

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;
  const message = JSON.parse(line) as Incoming;
  if (message.t === 'start') void start(message.chat, message.context, message.env);
  else if (message.t === 'call') void call(message.chat, message.id, message.method, message.args);
  else if (message.t === 'answer') {
    asks.get(message.ask)?.(message.answer);
    asks.delete(message.ask);
  } else if (message.t === 'wrapped') {
    const waiting = wraps.get(message.id);
    wraps.delete(message.id);
    if (message.error) waiting?.reject(new Error(message.error));
    else waiting?.resolve(message);
  }
});

// ouid gone, its chats go with it.
process.stdin.on('end', () => {
  void Promise.allSettled([...sessions.values()].map((session) => session.close())).then(() => process.exit(0));
});
