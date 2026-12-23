import { onLines, spawnAgentProcess, type AgentProcess } from '../../src/agents/process';
import type { DriverContext, DriverSession, DriverSink } from '../../src/agents/driver';
import type { ChatAnswer } from '../../src/agents/model';
import { ClaudeSession } from '../../src/agents/drivers/claude/session';
import { compareVersions } from '../../src/agents/binaries';

/** Older Claude Code leaves a turn hanging when the permission mode changes after one of its tools ran. */
const CLAUDE_MODE_MID_TURN_VERSION = '2.1.326';

type Json = Record<string, unknown>;

interface Launch {
  file: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
}

const METHODS = [
  'prompt',
  'send',
  'interrupt',
  'setModel',
  'setEffort',
  'setMode',
  'rewind',
  'compact',
  'stopBackground',
  'backgroundOutput',
] as const;

const sessions = new Map<string, ClaudeSession>();
const processes = new Map<string, Set<AgentProcess>>();
const asks = new Map<string, (answer: ChatAnswer) => void>();
const launches = new Map<string, { resolve: (launch: Launch) => void; reject: (error: Error) => void }>();
let next = 0;

function send(message: Json): void {
  process.stdout.write(JSON.stringify(message) + '\n');
}

function sinkFor(session: string): DriverSink {
  const call =
    (sink: string) =>
    (...args: unknown[]) =>
      send({ session, sink, args });
  return {
    node: call('node'),
    append: call('append'),
    remove: call('remove'),
    read: call('read'),
    session: call('session'),
    history: call('history'),
    reset: call('reset'),
    relaunch: call('relaunch'),
    log: call('log'),
    ask: (request) =>
      new Promise<ChatAnswer>((resolve) => {
        const ask = String(++next);
        asks.set(ask, resolve);
        send({ session, ask, request });
      }),
  };
}

/** The server decides how a process runs, sandbox and environment included; it is spawned here. */
function spawner(session: string): DriverContext['spawn'] {
  return async (spawn) => {
    const id = String(++next);
    const launch = await new Promise<Launch>((resolve, reject) => {
      launches.set(id, { resolve, reject });
      send({ session, spawn: id, request: spawn });
    });
    const proc = spawnAgentProcess(launch.file, launch.args, launch.cwd, launch.env);
    const own = processes.get(session) ?? new Set();
    processes.set(session, own);
    own.add(proc);
    proc.once('exit', () => own.delete(proc));
    return proc;
  };
}

async function start(session: string, message: Json): Promise<unknown> {
  const context = message.context as Pick<
    DriverContext,
    'cwd' | 'projectPath' | 'sessionId' | 'resume' | 'mode' | 'instructions'
  >;
  const claude = new ClaudeSession(
    {
      ...context,
      resume: context.resume ?? null,
      spawn: spawner(session),
      sink: sinkFor(session),
      preferences: { piApprovals: false, acpCommand: '' },
    },
    String(message.binary),
  );
  const version = typeof message.version === 'string' ? message.version : '';
  claude.modeMidTurn = !!version && compareVersions(version, CLAUDE_MODE_MID_TURN_VERSION) >= 0;
  await claude.open();
  sessions.set(session, claude);
  return { capabilities: claude.capabilities, modeMidTurn: claude.modeMidTurn };
}

async function call(session: string, method: string, args: unknown[]): Promise<unknown> {
  const claude = sessions.get(session);
  if (!claude) throw new Error('Claude is not running');
  if (method === 'close') {
    sessions.delete(session);
    await claude.close();
    return null;
  }
  if (method === 'mcp') return mcp(claude, args[0] as Json);
  if (!(METHODS as readonly string[]).includes(method)) throw new Error(`No method ${method}`);
  const fn = (claude as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[method];
  return (await fn.apply(claude, args)) ?? null;
}

async function mcp(claude: DriverSession, action: Json): Promise<string | null> {
  const servers = claude.mcp!;
  switch (action.kind) {
    case 'refresh':
      await servers.refresh();
      return null;
    case 'add':
      await servers.add(action.spec as never, action.scope as 'user' | 'project');
      return null;
    case 'remove':
      await servers.remove(String(action.name), action.scope as 'user' | 'project');
      return null;
    case 'approve':
      await servers.approve(String(action.name));
      return null;
    case 'sign-in':
      return servers.signIn(String(action.name));
  }
  throw new Error(`No MCP action ${String(action.kind)}`);
}

function kill(session: string, signal: NodeJS.Signals): void {
  for (const proc of processes.get(session) ?? []) proc.kill(signal);
}

function reply(id: unknown, work: Promise<unknown>): void {
  work.then(
    (result) => send({ id, result: result ?? null }),
    (error: unknown) => send({ id, error: error instanceof Error ? error.message : String(error) }),
  );
}

onLines(process.stdin, (line) => {
  const message = JSON.parse(line) as Json;
  const session = String(message.session ?? '');
  switch (message.op) {
    case 'start':
      return reply(message.id, start(session, message));
    case 'call':
      return reply(message.id, call(session, String(message.method), (message.args as unknown[]) ?? []));
    case 'kill':
      return kill(session, (message.signal as NodeJS.Signals) ?? 'SIGTERM');
    case 'answer': {
      const resolve = asks.get(String(message.ask));
      asks.delete(String(message.ask));
      return resolve?.(message.answer as ChatAnswer);
    }
    case 'launched': {
      const waiter = launches.get(String(message.spawn));
      launches.delete(String(message.spawn));
      if (message.error) waiter?.reject(new Error(String(message.error)));
      else waiter?.resolve(message.launch as Launch);
      return;
    }
  }
});

function endAll(): never {
  for (const session of processes.keys()) kill(session, 'SIGTERM');
  process.exit(0);
}

process.stdin.on('end', endAll);
process.on('SIGTERM', endAll);
process.on('SIGINT', endAll);
