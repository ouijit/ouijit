/**
 * Each agent driver, through the real chat host, against a cassette of that
 * agent's own stdio. Re-record with `RECORD_CASSETTES=1` and the agents
 * installed and signed in; replay needs neither.
 */

import { describe, test, expect, vi, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { deflateSync } from 'node:zlib';
import { ChatHost } from '../../../chat/host';
import { CLI_REFERENCE } from '../../../hookServer';
import { getCliReferencePath } from '../../../cliReferencePath';
import { getDriver } from '../../../chat/drivers';
import type { spawnAgentProcess } from '../../../agents';
import { CHAT_AGENT_IDS, NAMED_AGENT_IDS, NAMED_AGENTS } from '../../../agents/registry';
import { listTrash, purgeChat } from '../../../trash';
import { _resetCacheForTesting, getChatRepo, setGlobalSetting } from '../../../db';
import { taskKey } from '../../../chat/preferences';
import { NO_CAPABILITIES, pendingRequests } from '../../../chat/model';
import type { ChatAgentId, ChatNode, ChatSnapshot, RequestNode, ToolCallNode } from '../../../chat/model';
import {
  loadCassette,
  loadCassettes,
  recording,
  recordingSpawn,
  replayingSpawn,
  cassettePath,
  type Cassette,
} from './cassette';
import { writeFakeExecutable } from '../../fakeExecutable';

const FOLLOW_UP = 'What is the name of the file you just created? Reply with only the file name.';
const PROMPT =
  'Create a file named hello.txt containing the single word hi, using your file editing tool. Then reply with exactly: done';

let fakeBin: string;
const originalPath = process.env.PATH;

beforeAll(() => {
  _resetCacheForTesting();
  // Every agent is handed the CLI reference the app installs; the test home has none until this.
  fs.mkdirSync(path.dirname(getCliReferencePath()), { recursive: true });
  fs.writeFileSync(getCliReferencePath(), CLI_REFERENCE);
  if (recording) return;
  fakeBin = fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-agents-'));
  for (const agent of NAMED_AGENT_IDS) {
    if (!fs.existsSync(cassettePath(agent))) continue;
    const { version } = loadCassette(agent);
    writeFakeExecutable(path.join(fakeBin, NAMED_AGENTS[agent].command), `#!/bin/sh\necho "${version ?? '99.0.0'}"\n`);
  }
  process.env.PATH = `${fakeBin}:${originalPath}`;
  // Claude's history import reads its session files in-process rather than
  // through the agent's stdio, so replay points it at an empty config dir.
  process.env.CLAUDE_CONFIG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-claude-'));
});

afterAll(() => {
  process.env.PATH = originalPath;
  delete process.env.CLAUDE_CONFIG_DIR;
});

function repo(): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-chat-')));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  return dir;
}

async function until(
  host: ChatHost,
  id: string,
  done: (snapshot: ChatSnapshot) => boolean,
  timeoutMs: number,
): Promise<ChatSnapshot> {
  const started = Date.now();
  for (;;) {
    const snapshot = host.snapshot(id)!;
    if (done(snapshot)) return snapshot;
    if (Date.now() - started > timeoutMs) {
      throw new Error(
        `timed out; status ${snapshot.info.status} ${snapshot.info.statusDetail ?? ''}\n${JSON.stringify(snapshot.nodes.map((n) => ('text' in n ? `${n.kind}: ${n.text.slice(0, 80)}` : n.kind)))}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** Says yes to whatever the agent asks, from outside, the way a second client would. */
function approveEverything(host: ChatHost): () => void {
  return host.subscribe((sessionId, { event }) => {
    if (event.type !== 'node' || event.node.kind !== 'request' || event.node.status !== 'pending') return;
    const request = event.node as RequestNode;
    const allow = request.options.find((option) => option.kind === 'allow_once') ?? request.options[0];
    setImmediate(() =>
      host.answer(
        sessionId,
        request.id,
        allow ? { kind: 'option', optionId: allow.id } : { kind: 'answers', answers: {} },
      ),
    );
  });
}

const timeout = recording ? 240_000 : 20_000;

async function hostFor(
  agent: ChatAgentId,
): Promise<{ host: ChatHost; spawn: ReturnType<typeof replayingSpawn> | null }> {
  if (recording) {
    const probe = await getDriver(agent).probe();
    return { host: new ChatHost({ spawnProcess: recordingSpawn(agent, agent, probe.version) }), spawn: null };
  }
  const spawn = replayingSpawn(loadCassettes(agent));
  return { host: new ChatHost({ spawnProcess: spawn }), spawn };
}

/** Keeps what the driver writes to each agent it spawns, as written. */
function keepingWrites(spawn: typeof spawnAgentProcess, written: string[]): typeof spawnAgentProcess {
  return (...args) => {
    const agent = spawn(...args);
    const write = agent.stdin.write.bind(agent.stdin) as (chunk: unknown, ...rest: unknown[]) => boolean;
    agent.stdin.write = ((chunk: unknown, ...rest: unknown[]) => {
      written.push(String(chunk));
      return write(chunk, ...rest);
    }) as typeof agent.stdin.write;
    return agent;
  };
}

function kinds(nodes: ChatNode[]): string[] {
  return nodes.map((node) => node.kind);
}

describe.each(CHAT_AGENT_IDS)('%s in chat', (agent) => {
  const available = recording || fs.existsSync(cassettePath(agent));

  test.skipIf(!available)(
    'runs a turn that edits a file, keeps the transcript, and resumes the conversation',
    async () => {
      const cwd = repo();
      // The generic ACP driver, run against a real ACP agent: opencode's own ACP mode.
      if (agent === 'acp') await setGlobalSetting('chat:acpCommand', 'opencode acp');
      const { host } = await hostFor(agent);
      const stop = approveEverything(host);
      const id = `pty-test-${agent}`;

      const started = await host.start({ id, agent, projectPath: cwd, cwd, taskId: null });
      expect(started.info.status, started.info.statusDetail).toBe('idle');
      expect(started.info.capabilities.interrupt).toBe(true);

      await host.prompt(id, { text: PROMPT });
      const finished = await until(
        host,
        id,
        (s) => s.info.status === 'idle' && s.nodes.some((n) => n.kind === 'assistant_message' && /done/i.test(n.text)),
        timeout,
      );

      expect(finished.info.agentSessionId).toBeTruthy();
      const users = finished.nodes.filter((n) => n.kind === 'user_message');
      expect(users.map((n) => n.text)).toEqual([PROMPT]);
      const edit = finished.nodes.find(
        (n): n is ToolCallNode => n.kind === 'tool_call' && (n.tool === 'edit' || n.tool === 'command'),
      );
      expect(edit, JSON.stringify(kinds(finished.nodes))).toBeDefined();
      expect(edit!.status).toBe('completed');
      // Timed from when it was first seen to when it was seen to finish.
      expect(edit!.endedAt).toBeGreaterThanOrEqual(edit!.createdAt);
      expect(finished.nodes.every((n) => n.kind !== 'request' || n.status !== 'pending')).toBe(true);

      if (recording) {
        expect(fs.readFileSync(path.join(cwd, 'hello.txt'), 'utf8').trim()).toBe('hi');
      }

      // A second process picks the same conversation up: the agent remembers
      // the first turn, and the transcript keeps it. Asked for eagerly, the
      // stored transcript comes back before the agent is up; asked for while
      // the first process is still going, the start waits for it.
      const stopping = host.stop(id);
      const reopened = await host.start({ id, agent, projectPath: cwd, cwd, taskId: null, eager: true });
      await stopping;
      expect(reopened.info.status).toBe('starting');
      expect(kinds(reopened.nodes)).toEqual(kinds(finished.nodes));
      const resumed = await until(host, id, (s) => s.info.status !== 'starting', timeout);
      expect(resumed.info.status, resumed.info.statusDetail).toBe('idle');
      expect(resumed.info.agentSessionId).toBe(finished.info.agentSessionId);
      await host.prompt(id, { text: FOLLOW_UP });
      const after = await until(
        host,
        id,
        (s) =>
          s.info.status === 'idle' &&
          s.nodes.filter((n) => n.kind === 'assistant_message' && /hello\.txt/i.test(n.text)).length > 0,
        timeout,
      );
      expect(after.nodes.filter((n) => n.kind === 'user_message').map((n) => n.text)).toEqual([PROMPT, FOLLOW_UP]);

      // The first turn took several requests and the follow-up one, so a count
      // summed over a turn's requests would shrink here where the context grew.
      const first = finished.info.usage!;
      const second = after.info.usage!;
      expect(first.contextTokens).toBeGreaterThan(0);
      expect(second.contextTokens).toBeGreaterThanOrEqual(first.contextTokens);
      expect(second.contextTokens).toBeLessThan(second.contextWindow ?? Infinity);
      await host.stop(id);
      stop();
    },
    timeout * 2,
  );
});

describe.each(NAMED_AGENT_IDS)('%s steered mid-turn', (agent) => {
  const name = `${agent}-steer`;
  const available = recording || fs.existsSync(cassettePath(name));

  test.skipIf(!available)(
    'a message sent while the agent works joins the running turn',
    async () => {
      const cwd = repo();
      const probe = recording ? await getDriver(agent).probe() : null;
      const host = new ChatHost({
        spawnProcess: recording ? recordingSpawn(name, agent, probe?.version) : replayingSpawn(loadCassettes(name)),
      });
      const stop = approveEverything(host);
      const id = `pty-steer-${agent}`;
      await host.start({ id, agent, projectPath: cwd, cwd, taskId: null });

      await host.prompt(id, { text: 'Run the shell command `sleep 6` and then tell me it finished.' });
      await until(host, id, (s) => s.nodes.some((n) => n.kind === 'tool_call' && n.status === 'running'), timeout);
      await host.prompt(id, { text: 'Also end your final reply with the word banana.' });

      const done = await until(
        host,
        id,
        (s) =>
          s.info.status === 'idle' && s.nodes.some((n) => n.kind === 'assistant_message' && /banana/i.test(n.text)),
        timeout,
      );
      const users = done.nodes.filter((n) => n.kind === 'user_message');
      expect(users.map((n) => n.delivery)).toEqual(['prompt', 'steer']);
      // It sits where the agent read it: after the command it was sent during, before the reply that heeds it.
      const at = (match: (n: ChatNode) => boolean) => done.nodes.findIndex(match);
      const steer = at((n) => n.kind === 'user_message' && n.delivery === 'steer');
      expect(at((n) => n.kind === 'tool_call')).toBeLessThan(steer);
      expect(at((n) => n.kind === 'assistant_message' && /banana/i.test(n.text))).toBeGreaterThan(steer);
      await host.stop(id);
      stop();
    },
    timeout * 2,
  );
});

describe('claude written to as it finishes a turn', () => {
  const name = 'claude-steer-late';
  const available = recording || fs.existsSync(cassettePath(name));

  test.skipIf(!available)(
    'a message sent while it works toward its last reply waits below that reply, then opens the next turn',
    async () => {
      const cwd = repo();
      const probe = recording ? await getDriver('claude').probe() : null;
      const host = new ChatHost({
        spawnProcess: recording ? recordingSpawn(name, 'claude', probe?.version) : replayingSpawn(loadCassettes(name)),
      });
      const id = 'pty-steer-late';
      await host.start({ id, agent: 'claude', projectPath: cwd, cwd, taskId: null });

      await host.prompt(id, {
        text: 'Without using any tools, write a 200-word paragraph about lighthouses. Do not ask me anything.',
      });
      // While it thinks, before the paragraph it is about to write has begun.
      await until(
        host,
        id,
        (s) => s.nodes.some((n) => n.kind === 'reasoning') && !s.nodes.some((n) => n.kind === 'assistant_message'),
        timeout,
      );
      await host.prompt(id, { text: 'Now reply with only the word banana.' });

      const done = await until(
        host,
        id,
        (s) =>
          s.info.status === 'idle' &&
          s.nodes.some((n) => n.kind === 'assistant_message' && /^\W*banana\W*$/i.test(n.text.trim())),
        timeout,
      );
      const kinds = done.nodes.flatMap((n) =>
        n.kind === 'user_message' ? [`user:${n.delivery}`] : n.kind === 'assistant_message' ? ['reply'] : [],
      );
      // The paragraph was written without it; it went to Claude as the next turn, which it opens.
      expect(kinds[0]).toBe('user:prompt');
      expect(kinds.at(-2)).toBe('user:prompt');
      expect(kinds.at(-1)).toBe('reply');
      expect(kinds.slice(1, -2)).toContain('reply');
      expect(kinds.slice(1, -2).every((kind) => kind === 'reply')).toBe(true);
      await host.stop(id);
    },
    timeout * 2,
  );
});

describe('claude taking up background work on its own', () => {
  const name = 'claude-self-turn';
  const available = recording || fs.existsSync(cassettePath(name));

  test.skipIf(!available)(
    'reads as a turn of its own, running until it ends, though nothing was sent to start it',
    async () => {
      const cwd = repo();
      const probe = recording ? await getDriver('claude').probe() : null;
      const host = new ChatHost({
        spawnProcess: recording ? recordingSpawn(name, 'claude', probe?.version) : replayingSpawn(loadCassettes(name)),
      });
      const stop = approveEverything(host);
      const id = 'pty-self-turn';
      const statuses: string[] = [];
      const listen = host.subscribe((sessionId, { event }) => {
        if (sessionId === id && event.type === 'session' && event.patch.status) statuses.push(event.patch.status);
      });
      await host.start({ id, agent: 'claude', projectPath: cwd, cwd, taskId: null });

      await host.prompt(id, {
        text:
          'Use your Bash tool with run_in_background set to true to run: sleep 8; echo finished-waiting. ' +
          'Then end your turn by replying with exactly: started. ' +
          'When you are told the command has finished, reply with exactly: done.',
      });
      await until(
        host,
        id,
        (s) => s.nodes.some((n) => n.kind === 'assistant_message' && /^\W*done\W*$/i.test(n.text.trim())),
        timeout,
      );
      await until(host, id, (s) => s.info.status === 'idle', timeout);

      // Its own turn ran as one: from idle to running and back, which is what tells Chat it finished.
      const turns = statuses.filter((status, i) => status !== statuses[i - 1]);
      const ends = turns.flatMap((status, i) => (status === 'idle' && turns[i - 1] === 'running' ? [i] : []));
      expect(ends.length).toBeGreaterThanOrEqual(2);
      listen();
      stop();
      await host.stop(id);
    },
    timeout * 2,
  );
});

describe('claude asked to compact mid-turn', () => {
  const name = 'claude-compact-queued';
  const available = recording || fs.existsSync(cassettePath(name));

  test.skipIf(!available)(
    'holds it as a queued message, then compacts once the turn is over',
    async () => {
      const cwd = repo();
      const probe = recording ? await getDriver('claude').probe() : null;
      const host = new ChatHost({
        spawnProcess: recording ? recordingSpawn(name, 'claude', probe?.version) : replayingSpawn(loadCassettes(name)),
      });
      const id = 'pty-compact-queued';
      await host.start({ id, agent: 'claude', projectPath: cwd, cwd, taskId: null });

      // Sent straight behind the first: a replay plays a turn out as soon as it has the input that started it.
      const first = host.prompt(id, {
        text: 'Without using any tools, write a 150-word paragraph about lighthouses. Do not ask me anything.',
      });
      const sent = await host.prompt(id, { text: '/compact Keep only that the topic was lighthouses' }, 'queue');
      await first;
      expect(sent).toMatch(/^user-/);
      expect(host.snapshot(id)!.nodes.find((n) => n.id === sent)).toMatchObject({ delivery: 'queued' });

      const done = await until(
        host,
        id,
        (s) => s.info.status === 'idle' && !s.info.compacting && s.nodes.some((n) => n.kind === 'compaction'),
        timeout,
      );
      // The paragraph came first and the compaction after it, in the queued message's place.
      const order = done.nodes.flatMap((n) =>
        n.kind === 'assistant_message' ? ['reply'] : n.kind === 'compaction' ? ['compaction'] : [],
      );
      expect(order.indexOf('reply')).toBeLessThan(order.indexOf('compaction'));
      expect(done.nodes.some((n) => n.id === sent)).toBe(false);
      await host.stop(id);
    },
    timeout * 2,
  );
});

describe.each(['claude', 'codex', 'pi'] as const)('%s stopped mid-turn', (agent) => {
  const name = `${agent}-stopped`;
  const available = recording || fs.existsSync(cassettePath(name));

  test.skipIf(!available)(
    'reads as the user stopping it, live and once the conversation is reopened',
    async () => {
      const cwd = repo();
      const probe = recording ? await getDriver(agent).probe() : null;
      const host = new ChatHost({
        spawnProcess: recording ? recordingSpawn(name, agent, probe?.version) : replayingSpawn(loadCassettes(name)),
      });
      const stop = approveEverything(host);
      const id = `pty-stopped-${agent}`;
      await host.start({ id, agent, projectPath: cwd, cwd, taskId: null });
      await host.prompt(id, { text: 'Run the shell command `sleep 30` and then tell me it finished.' });
      await until(host, id, (s) => s.nodes.some((n) => n.kind === 'tool_call' && n.status === 'running'), timeout);
      // Anyone watching hears the stop asked for at once, before the agent acts on it.
      const stopping = host.interrupt(id);
      expect(host.snapshot(id)!.info.stopping).toBe(true);
      await stopping;

      const reads = (s: ChatSnapshot) => {
        expect(s.nodes.filter((n) => n.kind === 'user_message').map((n) => n.text)).toEqual([
          'Run the shell command `sleep 30` and then tell me it finished.',
        ]);
        expect(s.nodes.filter((n) => n.kind === 'notice').map((n) => [n.level, n.text])).toEqual([['info', 'Stopped']]);
        // Claude says which tool the stop cut off.
        if (agent === 'claude')
          expect(s.nodes.find((n) => n.kind === 'tool_call')).toMatchObject({ status: 'interrupted' });
      };
      const stopped = await until(
        host,
        id,
        (s) => s.info.status === 'idle' && s.nodes.some((n) => n.kind === 'notice'),
        timeout,
      );
      reads(stopped);
      expect(stopped.info.stopping).toBe(false);

      await host.stop(id);
      await host.start({ id, agent, projectPath: cwd, cwd, taskId: null });
      reads(host.snapshot(id)!);
      await host.stop(id);
      stop();
    },
    timeout * 2,
  );
});

describe.each(['claude', 'codex', 'pi'] as const)('%s redirected mid-turn', (agent) => {
  const name = `${agent}-redirected`;
  const available = recording || fs.existsSync(cassettePath(name));

  test.skipIf(!available)(
    'a steered message is unread until its step ends, and one that interrupts stops the turn and starts the next',
    async () => {
      const cwd = repo();
      const probe = recording ? await getDriver(agent).probe() : null;
      const host = new ChatHost({
        spawnProcess: recording ? recordingSpawn(name, agent, probe?.version) : replayingSpawn(loadCassettes(name)),
      });
      const stop = approveEverything(host);
      const id = `pty-redirected-${agent}`;
      await host.start({ id, agent, projectPath: cwd, cwd, taskId: null });
      await host.prompt(id, { text: 'Run the shell command `sleep 30` and then tell me it finished.' });
      await until(host, id, (s) => s.nodes.some((n) => n.kind === 'tool_call' && n.status === 'running'), timeout);

      // Sent while a command runs, it waits to be read, and whoever sent it can see so.
      const steered = await host.prompt(id, { text: 'Also mention the word banana.' });
      expect(host.unread(id)).toEqual([{ id: steered, text: 'Also mention the word banana.', delivery: 'steer' }]);

      // Sent to interrupt, it stops the turn, command and all, and starts the next.
      const redirect = 'Stop that. Reply with only: redirected';
      const sent = await host.prompt(id, { text: redirect }, 'interrupt');
      const done = await until(
        host,
        id,
        (s) =>
          s.info.status === 'idle' && s.nodes.some((n) => n.kind === 'assistant_message' && /redirected/i.test(n.text)),
        timeout,
      );
      const at = (match: (n: ChatNode) => boolean) => done.nodes.findIndex(match);
      expect(at((n) => n.kind === 'notice' && n.text === 'Stopped')).toBeLessThan(at((n) => n.id === sent));
      expect(done.nodes.find((n) => n.id === sent)).toMatchObject({ delivery: 'prompt' });
      expect(host.unread(id).map((m) => m.id)).not.toContain(sent);
      await host.stop(id);
      stop();
    },
    timeout * 2,
  );
});

describe('claude rewound and forked', () => {
  const available = recording || fs.existsSync(cassettePath('claude-rewind'));

  test.skipIf(!available)(
    'a rewind forgets the later message, and a fork carries the conversation into a new session',
    async () => {
      const cwd = repo();
      const probe = recording ? await getDriver('claude').probe() : null;
      const host = new ChatHost({
        spawnProcess: recording
          ? recordingSpawn('claude-rewind', 'claude', probe?.version)
          : replayingSpawn(loadCassettes('claude-rewind')),
      });
      const id = 'pty-rewind';
      const idle = (min: number) => (s: ChatSnapshot) =>
        s.info.status === 'idle' && s.nodes.filter((n) => n.kind === 'assistant_message').length >= min;
      await host.start({ id, agent: 'claude', projectPath: cwd, cwd, taskId: null });
      await host.prompt(id, { text: 'Remember the word apple. Reply with only: ok' });
      await until(host, id, idle(1), timeout);
      const pear = await host.prompt(id, { text: 'Forget apple; remember the word pear instead. Reply with only: ok' });
      await until(host, id, idle(2), timeout);

      await host.rewind(id, pear);
      expect(host.snapshot(id)!.nodes.some((n) => n.id === pear)).toBe(false);
      await host.prompt(id, { text: 'Which word did I ask you to remember? Reply with only the word.' });
      const rewound = await until(
        host,
        id,
        (s) => s.info.status === 'idle' && s.nodes.some((n) => n.kind === 'assistant_message' && /apple/i.test(n.text)),
        timeout,
      );
      expect(rewound.nodes.some((n) => n.kind === 'assistant_message' && /pear/i.test(n.text))).toBe(false);

      const fork = await host.fork(id);
      expect(fork.info.id).not.toBe(id);
      expect(fork.info.status).toBe('idle');
      const forkedFrom = rewound.info.agentSessionId;
      await host.prompt(fork.info.id, { text: 'Repeat the word you are remembering. Reply with only the word.' });
      const forked = await until(
        host,
        fork.info.id,
        (s) =>
          s.info.status === 'idle' &&
          s.nodes.filter((n) => n.kind === 'assistant_message' && /apple/i.test(n.text)).length >= 2,
        timeout,
      );
      expect(forked.info.agentSessionId).not.toBe(forkedFrom);
      await host.stop(fork.info.id);
      await host.stop(id);
    },
    timeout * 3,
  );
});

// Claude's record is its session file, which a cassette of its stdio does not
// hold; 'claude compacted in its terminal' covers its import.
describe.each(['codex', 'pi', 'opencode'] as const)('%s compacted', (agent) => {
  const name = `${agent}-compact`;
  const available = recording || fs.existsSync(cassettePath(name));

  test.skipIf(!available)(
    'a compacted conversation reopens looking as it did live',
    async () => {
      const cwd = repo();
      const probe = recording ? await getDriver(agent).probe() : null;
      const host = new ChatHost({
        spawnProcess: recording ? recordingSpawn(name, agent, probe?.version) : replayingSpawn(loadCassettes(name)),
      });
      const id = `pty-compact-${agent}`;
      // pi refuses to compact a conversation shorter than the 20k tokens it
      // keeps verbatim, so its first turn reads enough to pass that.
      const remember = 'Remember the word apple. Reply with only: ok';
      const first = agent === 'pi' ? `Read notes-1.txt and notes-2.txt with your read tool. ${remember}` : remember;
      for (const part of [1, 2]) {
        const line = `${'lorem ipsum dolor sit amet '.repeat(3)}\n`;
        fs.writeFileSync(path.join(cwd, `notes-${part}.txt`), line.repeat(500));
      }
      const replies = (min: number) => (s: ChatSnapshot) =>
        s.info.status === 'idle' && s.nodes.filter((n) => n.kind === 'assistant_message').length >= min;
      await host.start({ id, agent, projectPath: cwd, cwd, taskId: null });
      await host.prompt(id, { text: first });
      await until(host, id, replies(1), timeout);
      const uncompacted = host.snapshot(id)!.info.usage!.contextTokens;
      // What the meter shows between the compaction and the next turn.
      const meterAfterCompaction: (number | undefined)[] = [];
      let phase: 'before' | 'compacted' | 'next turn' = 'before';
      const unsubscribe = host.subscribe((sessionId, { event }) => {
        if (sessionId !== id || (event.type !== 'node' && event.type !== 'session')) return;
        if (event.type === 'node' && event.node.kind === 'compaction' && phase === 'before') phase = 'compacted';
        else if (event.type === 'node' && event.node.kind === 'assistant_message' && phase === 'compacted') {
          phase = 'next turn';
        } else if (phase === 'compacted' && event.type === 'session' && 'usage' in event.patch) {
          meterAfterCompaction.push(event.patch.usage?.contextTokens);
        }
      });
      const compacting = host.compact(id);
      expect(host.snapshot(id)!.info).toMatchObject({ status: 'running', compacting: expect.any(Number) });
      // Asked before the compaction is done, it waits for it rather than being summarized away.
      const asked = 'Which word did I ask you to remember? Reply with only the word.';
      await host.prompt(id, { text: asked });
      expect(host.snapshot(id)!.nodes.at(-1)).toMatchObject({ text: asked, delivery: 'queued' });
      await compacting;
      const live = await until(
        host,
        id,
        (s) => s.info.status === 'idle' && s.nodes.some((n) => n.kind === 'assistant_message' && /apple/i.test(n.text)),
        timeout,
      );
      unsubscribe();
      expect(live.info.compacting).toBeNull();
      // Codex reports the size it compacted to; pi and opencode report none until the next turn.
      expect(meterAfterCompaction).not.toEqual([]);
      expect(meterAfterCompaction[0] ?? 0).toBeLessThan(uncompacted);
      const order = live.nodes.map((n) => n.kind);
      expect(order.indexOf('compaction')).toBeLessThan(order.lastIndexOf('user_message'));
      await host.stop(id);

      await host.start({ id, agent, projectPath: cwd, cwd, taskId: null });
      const reopened = await until(host, id, (s) => s.info.status === 'idle', timeout);
      const users = (s: ChatSnapshot) => s.nodes.filter((n) => n.kind === 'user_message').map((n) => n.text);
      expect(users(live)).toEqual([first, asked]);
      expect(users(reopened)).toEqual(users(live));
      expect(kinds(reopened.nodes)).toEqual(kinds(live.nodes));
      await host.stop(id);
    },
    timeout * 3,
  );
});

describe('a chat started on a model', () => {
  test.skipIf(recording || !fs.existsSync(cassettePath('codex')) || !fs.existsSync(cassettePath('home-chat-claude')))(
    'takes that model before its first message, and fails to start on one its agent lacks, naming those it has',
    async () => {
      const cwd = repo();
      // The recording answered model/list after the first turn began; codex answers it at once, before any turn.
      const [codex, ...later] = loadCassettes('codex');
      const answer = (id: number) =>
        codex.entries.findIndex((entry) => entry.dir === 'out' && JSON.parse(entry.line).id === id);
      const entries = [...codex.entries];
      const [models] = entries.splice(answer(3), 1);
      entries.splice(answer(2) + 1, 0, models);
      const written: string[] = [];
      const host = new ChatHost({
        spawnProcess: keepingWrites(replayingSpawn([{ ...codex, entries }, ...later]), written),
      });
      const stop = approveEverything(host);
      const id = 'pty-model-codex';
      const started = await host.start({
        id,
        agent: 'codex',
        projectPath: cwd,
        cwd,
        taskId: null,
        model: 'GPT-5.6-Luna',
      });
      expect(started.info).toMatchObject({ status: 'idle', model: 'gpt-5.6-luna' });
      await host.prompt(id, { text: PROMPT });
      await until(host, id, (s) => s.nodes.some((n) => n.kind === 'assistant_message'), timeout);
      const turn = written.map((line) => JSON.parse(line)).find((line) => line.method === 'turn/start');
      expect(turn.params.model).toBe('gpt-5.6-luna');
      stop();
      await host.stopAll();

      // A recording whose agent answered initialize before any message, as a live one does.
      const claude = new ChatHost({ spawnProcess: replayingSpawn(loadCassettes('home-chat-claude')) });
      const refused = await claude.start({
        id: 'pty-model-claude',
        agent: 'claude',
        projectPath: cwd,
        cwd,
        taskId: null,
        model: 'gpt-5.6-luna',
      });
      expect(refused.info.status).toBe('error');
      expect(refused.info.statusDetail).toMatch(
        /^No model called gpt-5.6-luna for Claude Code\. Choose one of: .*\bsonnet\b/,
      );
      await claude.stopAll();
    },
    timeout,
  );

  const name = 'claude-model';
  test.skipIf(!(recording || fs.existsSync(cassettePath(name))))(
    'Claude Code runs its first turn on that model',
    async () => {
      const cwd = repo();
      const probe = recording ? await getDriver('claude').probe() : null;
      const written: string[] = [];
      const host = new ChatHost({
        spawnProcess: keepingWrites(
          recording ? recordingSpawn(name, 'claude', probe?.version) : replayingSpawn(loadCassettes(name)),
          written,
        ),
      });
      const id = 'pty-haiku-claude';
      const started = await host.start({ id, agent: 'claude', projectPath: cwd, cwd, taskId: null, model: 'haiku' });
      expect(started.info).toMatchObject({ status: 'idle', model: 'haiku' });
      await host.prompt(id, { text: 'Without using any tools, reply with exactly: done' });
      const done = await until(
        host,
        id,
        (s) => s.info.status === 'idle' && s.nodes.some((n) => n.kind === 'assistant_message'),
        timeout,
      );
      const lines = written.flatMap((chunk) => chunk.split('\n').filter(Boolean)).map((line) => JSON.parse(line));
      const switched = lines.findIndex((line) => line.request?.subtype === 'set_model');
      expect(lines[switched].request.model).toBe('haiku');
      expect(switched).toBeLessThan(lines.findIndex((line) => line.type === 'user'));
      // Read back from Claude's own report of the model the turn ran on.
      expect(done.info.model).toBe('haiku');
      await host.stop(id);
    },
    timeout,
  );
});

describe("a project's chats", () => {
  // Replays the first turn of the plain claude cassette, which a recording here would overwrite.
  test.skipIf(recording || !fs.existsSync(cassettePath('claude')))(
    "are listed by what was first asked in each, its tasks' and its own, and its own go to the trash and back",
    async () => {
      const cwd = repo();
      const host = new ChatHost({ spawnProcess: replayingSpawn(loadCassettes('claude')) });
      const stop = approveEverything(host);
      for (const [id, taskId] of [
        ['pty-task-chat', 7],
        ['pty-project-chat', null],
      ] as const) {
        await host.start({ id, agent: 'claude', projectPath: cwd, cwd, taskId });
        expect(host.cardChats(cwd).map((c) => c.id)).not.toContain(id);
        await host.prompt(id, { text: PROMPT });
        await until(host, id, (s) => s.info.status === 'idle' && s.nodes.length > 1, timeout);
      }
      await host.stop('pty-task-chat');
      const listed = (taskId: number | null) =>
        expect.objectContaining({ taskId, agent: 'claude', firstMessage: PROMPT });
      // A running chat's transcript is saved a moment after it changes.
      await vi.waitFor(() => expect(host.cardChats(cwd)).toEqual(expect.arrayContaining([listed(7), listed(null)])));

      // Only a project's own chat goes to the trash alone: a task's goes with its task.
      await expect(host.trashProjectChat('pty-task-chat')).rejects.toThrow();
      await host.trashProjectChat('pty-project-chat');
      expect(host.isLive('pty-project-chat')).toBe(false);
      expect(host.cardChats(cwd).map((c) => c.id)).toEqual(['pty-task-chat']);
      expect(listTrash().chats).toEqual([
        expect.objectContaining({ id: 'pty-project-chat', title: PROMPT, projectPath: cwd, messages: 1 }),
      ]);

      host.restoreProjectChat('pty-project-chat');
      expect(listTrash().chats).toEqual([]);
      expect(
        host
          .cardChats(cwd)
          .map((c) => c.id)
          .sort(),
      ).toEqual(['pty-project-chat', 'pty-task-chat']);

      // Deleted for good only from the trash.
      await host.trashProjectChat('pty-project-chat');
      await purgeChat('pty-project-chat');
      expect(getChatRepo().get('pty-project-chat')).toBeUndefined();
      expect(host.cardChats(cwd).map((c) => c.id)).toEqual(['pty-task-chat']);
      stop();
    },
    timeout * 2,
  );
});

describe('claude compacted in its terminal', () => {
  // Writes the session file a terminal compaction leaves, which a recording
  // would put in the real config dir.
  test.skipIf(recording || !fs.existsSync(cassettePath('claude')))(
    'a chat picking the conversation back up keeps what came before the compaction and shows no summary',
    async () => {
      const cwd = repo();
      const host = new ChatHost({ spawnProcess: replayingSpawn(loadCassettes('claude')) });
      const stop = approveEverything(host);
      const id = 'pty-compacted';
      await host.start({ id, agent: 'claude', projectPath: cwd, cwd, taskId: null });
      await host.prompt(id, { text: PROMPT });
      const before = await until(
        host,
        id,
        (s) => s.info.status === 'idle' && s.nodes.some((n) => n.kind === 'assistant_message' && /done/i.test(n.text)),
        timeout,
      );
      await host.stop(id);

      const sessionId = before.info.agentSessionId!;
      const at = (seconds: number) => new Date(Date.UTC(2026, 10, 1, 9, 0, seconds)).toISOString();
      const line = (uuid: string, parentUuid: string | null, seconds: number, rest: object) =>
        JSON.stringify({ uuid, parentUuid, sessionId, cwd, isSidechain: false, timestamp: at(seconds), ...rest });
      const user = (content: string, extra: object = {}) => ({
        type: 'user',
        message: { role: 'user', content },
        ...extra,
      });
      const entries = [
        line('boundary', null, 0, {
          type: 'system',
          subtype: 'compact_boundary',
          content: 'Conversation compacted',
          compactMetadata: { trigger: 'manual', preTokens: 1000 },
        }),
        line(
          'summary',
          'boundary',
          1,
          user('This session is being continued from a previous conversation.', {
            isCompactSummary: true,
            isVisibleInTranscriptOnly: true,
          }),
        ),
        line('caveat', 'summary', 2, user('<local-command-caveat>Caveat</local-command-caveat>', { isMeta: true })),
        line('command', 'caveat', 2, user('<command-name>/compact</command-name>')),
        line('output', 'command', 2, user('<local-command-stdout>Compacted</local-command-stdout>')),
        line('asked', 'output', 10, user('Did that work?')),
        line('answered', 'asked', 14, {
          type: 'assistant',
          message: {
            id: 'msg_after',
            role: 'assistant',
            model: 'claude',
            type: 'message',
            content: [{ type: 'text', text: 'It did.' }],
          },
        }),
      ];
      const dir = path.join(process.env.CLAUDE_CONFIG_DIR!, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, `${sessionId}.jsonl`), entries.join('\n') + '\n');

      await host.start({ id, agent: 'claude', projectPath: cwd, cwd, taskId: null });
      const after = await until(host, id, (s) => s.nodes.some((n) => n.kind === 'compaction'), timeout);
      const users = after.nodes.filter((n) => n.kind === 'user_message').map((n) => n.text);
      expect(users).toEqual([PROMPT, 'Did that work?']);
      expect(kinds(after.nodes).slice(0, before.nodes.length)).toEqual(kinds(before.nodes));
      const compaction = after.nodes.findIndex((n) => n.kind === 'compaction');
      expect(compaction).toBe(before.nodes.length);
      const reply = after.nodes.find((n) => n.kind === 'assistant_message' && n.text === 'It did.')!;
      expect(reply.createdAt).toBe(Date.parse(at(14)));
      await host.stop(id);
      stop();
    },
    timeout * 2,
  );
});

describe('pi with approvals on', () => {
  const available = recording || fs.existsSync(cassettePath('pi-approvals'));

  test.skipIf(!available)(
    'asks before a tool call, and a decline keeps the file from being written',
    async () => {
      const cwd = repo();
      await setGlobalSetting('chat:piApprovals', '1');
      const probe = recording ? await getDriver('pi').probe() : null;
      const host = new ChatHost({
        spawnProcess: recording
          ? recordingSpawn('pi-approvals', 'pi', probe?.version)
          : replayingSpawn(loadCassettes('pi-approvals')),
      });
      const stop = host.subscribe((sessionId, { event }) => {
        if (event.type !== 'node' || event.node.kind !== 'request' || event.node.status !== 'pending') return;
        const block = event.node.options.find((option) => option.kind === 'reject_once');
        if (block) setImmediate(() => host.answer(sessionId, event.node.id, { kind: 'option', optionId: block.id }));
      });
      const id = 'pty-pi-approvals';
      await host.start({ id, agent: 'pi', projectPath: cwd, cwd, taskId: null });
      await host.prompt(id, {
        text: 'Use your write tool to create hello.txt containing hi. If it is blocked, reply with exactly: blocked',
      });
      const done = await until(
        host,
        id,
        (s) =>
          s.info.status === 'idle' && s.nodes.some((n) => n.kind === 'assistant_message' && /blocked/i.test(n.text)),
        timeout,
      );
      const request = done.nodes.find((n): n is RequestNode => n.kind === 'request');
      expect(request?.toolCallId).toMatch(/^pi-tool-/);
      expect(request?.options.map((option) => option.kind)).toEqual(['allow_once', 'allow_always', 'reject_once']);
      expect(request?.status).toBe('answered');
      if (recording) expect(fs.existsSync(path.join(cwd, 'hello.txt'))).toBe(false);
      await setGlobalSetting('chat:piApprovals', '');
      await host.stop(id);
      stop();
    },
    timeout * 2,
  );
});

describe.each(CHAT_AGENT_IDS)('%s told about Ouijit', (agent) => {
  const name = `${agent}-cli`;
  const available = recording || fs.existsSync(cassettePath(name));

  test.skipIf(!available)(
    'knows the ouijit CLI from the reference it is handed, without being shown it',
    async () => {
      const cwd = repo();
      if (agent === 'acp') await setGlobalSetting('chat:acpCommand', 'opencode acp');
      const probe = recording ? await getDriver(agent).probe() : null;
      const host = new ChatHost({
        spawnProcess: recording ? recordingSpawn(name, agent, probe?.version) : replayingSpawn(loadCassettes(name)),
      });
      const id = `pty-cli-${agent}`;
      await host.start({ id, agent, projectPath: cwd, cwd, taskId: null });
      await host.prompt(id, {
        text: 'Without running anything: what single shell command lists the tasks of this Ouijit project? Reply with only the command.',
      });
      const done = await until(
        host,
        id,
        (s) => s.info.status === 'idle' && s.nodes.some((n) => n.kind === 'assistant_message' && n.text.trim() !== ''),
        timeout,
      );
      const reply = done.nodes
        .filter((n) => n.kind === 'assistant_message')
        .map((n) => n.text)
        .join('\n');
      expect(reply).toMatch(/ouijit task list/);
      await host.stop(id);
    },
    timeout * 2,
  );
});

describe.each(CHAT_AGENT_IDS)('%s cleared', (agent) => {
  const name = `${agent}-clear`;
  const available = recording || fs.existsSync(cassettePath(name));

  test.skipIf(!available)(
    '/clear empties the transcript and the agent forgets the conversation, as in its terminal',
    async () => {
      const cwd = repo();
      if (agent === 'acp') await setGlobalSetting('chat:acpCommand', 'opencode acp');
      const probe = recording ? await getDriver(agent).probe() : null;
      const host = new ChatHost({
        spawnProcess: recording ? recordingSpawn(name, agent, probe?.version) : replayingSpawn(loadCassettes(name)),
      });
      const id = `pty-clear-${agent}`;
      await host.start({ id, agent, projectPath: cwd, cwd, taskId: null });
      await until(host, id, (s) => s.info.commands.some((c) => c.name === 'clear'), timeout);

      await host.prompt(id, { text: 'Remember the secret word apple. Reply with only: ok' });
      await until(
        host,
        id,
        (s) => s.info.status === 'idle' && s.nodes.some((n) => n.kind === 'assistant_message'),
        timeout,
      );
      const before = host.snapshot(id)!.info.agentSessionId;

      await host.prompt(id, { text: '/clear' });
      await until(host, id, (s) => s.nodes.length === 0 && s.info.agentSessionId !== before, timeout);

      await host.prompt(id, {
        text: 'What secret word did I ask you to remember? If none, reply with only: none',
      });
      const after = await until(
        host,
        id,
        (s) => s.info.status === 'idle' && s.nodes.some((n) => n.kind === 'assistant_message'),
        timeout,
      );
      expect(after.nodes.filter((n) => n.kind === 'user_message').map((n) => n.text)).toEqual([
        'What secret word did I ask you to remember? If none, reply with only: none',
      ]);
      const reply = after.nodes
        .filter((n) => n.kind === 'assistant_message')
        .map((n) => n.text)
        .join(' ');
      expect(reply).not.toMatch(/apple/i);
      await host.stop(id);
    },
    timeout * 3,
  );
});

describe('antigravity settings', () => {
  const name = 'antigravity-settings';
  const available = recording || fs.existsSync(cassettePath(name));

  test.skipIf(!available)(
    'its model, thinking level and mode are listed and can be changed before the first message',
    async () => {
      const cwd = repo();
      const probe = recording ? await getDriver('antigravity').probe() : null;
      const host = new ChatHost({
        spawnProcess: recording
          ? recordingSpawn(name, 'antigravity', probe?.version)
          : replayingSpawn(loadCassettes(name)),
      });
      const id = 'pty-settings-antigravity';
      await host.start({ id, agent: 'antigravity', projectPath: cwd, cwd, taskId: null });
      const { info } = host.snapshot(id)!;
      expect(info.capabilities).toMatchObject({ models: true, effort: true, modes: true });
      expect(info.modes.map((mode) => mode.id)).toContain('plan');
      expect(info.commands.map((command) => command.name)).toContain('effort');

      const model = info.models.find((option) => option.id !== info.model)!;
      await host.setModel(id, model.id);
      const effort = host.snapshot(id)!.info.efforts.find((option) => option.id !== info.effort)!;
      await host.setEffort(id, effort.id);
      expect(host.snapshot(id)!.info).toMatchObject({ model: model.id, effort: effort.id });
      await host.setMode(id, 'plan');
      // Planning has a model of its own, which agy names just after it answers.
      await until(host, id, (s) => s.info.mode === 'plan' && s.info.model === info.model, timeout);
      await host.stop(id);
    },
    timeout * 2,
  );
});

describe('antigravity running a command', () => {
  const name = 'antigravity-command';
  const available = recording || fs.existsSync(cassettePath(name));

  test.skipIf(!available)(
    'the command is on the call, for the approval and what reads it afterwards',
    async () => {
      const cwd = repo();
      const probe = recording ? await getDriver('antigravity').probe() : null;
      const host = new ChatHost({
        spawnProcess: recording
          ? recordingSpawn(name, 'antigravity', probe?.version)
          : replayingSpawn(loadCassettes(name)),
      });
      const id = 'pty-command-antigravity';
      approveEverything(host);
      await host.start({ id, agent: 'antigravity', projectPath: cwd, cwd, taskId: null });
      await host.prompt(id, {
        text: 'Run the shell command `printf ouijit-ran` once, with your command tool and nothing else. Then reply with exactly: done',
      });
      const { nodes } = await until(
        host,
        id,
        (s) => s.info.status === 'idle' && s.nodes.at(-1)?.kind === 'assistant_message',
        timeout,
      );
      expect(nodes.find((node) => node.kind === 'tool_call')).toMatchObject({
        tool: 'command',
        status: 'completed',
        command: 'printf ouijit-ran',
        output: expect.stringContaining('ouijit-ran'),
      });
      await host.stop(id);
    },
    timeout,
  );
});

/** A 64×64 PNG of one solid colour, so the only thing to say about it is the colour. */
function solidPng(file: string, [r, g, b]: [number, number, number]): void {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (bytes: Buffer) => {
    let c = 0xffffffff;
    for (const byte of bytes) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc(body), body.length + 4);
    return out;
  };
  const size = 64;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  header[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(size * 3).fill(Buffer.from([r, g, b]))]);
  fs.writeFileSync(
    file,
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk('IHDR', header),
      chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: size }, () => row)))),
      chunk('IEND', Buffer.alloc(0)),
    ]),
  );
}

describe.each(CHAT_AGENT_IDS)('%s seeing an image', (agent) => {
  const name = `${agent}-image`;
  const available = recording || fs.existsSync(cassettePath(name));

  test.skipIf(!available)(
    'an attached image reaches the agent as an image it can see',
    async () => {
      const cwd = repo();
      if (agent === 'acp') await setGlobalSetting('chat:acpCommand', 'opencode acp');
      const probe = recording ? await getDriver(agent).probe() : null;
      const host = new ChatHost({
        spawnProcess: recording ? recordingSpawn(name, agent, probe?.version) : replayingSpawn(loadCassettes(name)),
      });
      const id = `pty-image-${agent}`;
      const image = path.join(cwd, 'swatch.png');
      solidPng(image, [220, 20, 20]);
      await host.start({ id, agent, projectPath: cwd, cwd, taskId: null });
      expect(host.snapshot(id)!.info.capabilities.images).toBe(true);

      await host.prompt(id, {
        text: 'What single colour fills the attached image? Do not use any tools. Reply with only the colour name.',
        attachments: [{ path: image, name: 'swatch.png', mimeType: 'image/png' }],
      });
      const done = await until(
        host,
        id,
        (s) => s.info.status === 'idle' && s.nodes.some((n) => n.kind === 'assistant_message'),
        timeout,
      );
      const sent = done.nodes.find((n) => n.kind === 'user_message');
      expect(sent && 'attachments' in sent ? sent.attachments?.map((a) => a.name) : []).toEqual(['swatch.png']);
      const reply = done.nodes
        .filter((n) => n.kind === 'assistant_message')
        .map((n) => n.text)
        .join(' ');
      expect(reply).toMatch(/red/i);
      await host.stop(id);
    },
    timeout * 2,
  );
});

describe('claude background work', () => {
  const name = 'claude-background';
  const available = recording || fs.existsSync(cassettePath(name));

  test.skipIf(!available)(
    'a shell the agent leaves running is listed, timed and tied to its call until stopped, and its end is kept',
    async () => {
      const cwd = repo();
      const probe = recording ? await getDriver('claude').probe() : null;
      const host = new ChatHost({
        spawnProcess: recording ? recordingSpawn(name, 'claude', probe?.version) : replayingSpawn(loadCassettes(name)),
      });
      const unsubscribe = approveEverything(host);
      const id = 'pty-background-claude';
      await host.start({ id, agent: 'claude', projectPath: cwd, cwd, taskId: null });

      await host.prompt(id, {
        text: 'First use your Bash tool, in the foreground, to run: sleep 8 && echo ready. Then use your Bash tool with run_in_background set to true to run: sleep 600. Do not wait for it. Then reply with only: started',
      });
      const running = await until(
        host,
        id,
        (s) => s.info.status === 'idle' && (s.info.background ?? []).some((task) => task.kind === 'shell'),
        timeout,
      );
      const shell = running.info.background!.find((task) => task.kind === 'shell')!;
      expect(shell.description).toBeTruthy();
      expect(shell.startedAt).toBeGreaterThan(0);
      expect(running.nodes.some((n) => n.kind === 'tool_call' && n.id === shell.toolCallId)).toBe(true);

      await host.stopBackground(id, shell.id);
      const stopped = await until(
        host,
        id,
        (s) => !(s.info.background ?? []).some((task) => task.id === shell.id),
        timeout,
      );
      // Its end stays in the transcript, saying how it ended; a shell that ran in the turn leaves none.
      expect(stopped.nodes.filter((n) => n.kind === 'notice' && n.ended)).toHaveLength(1);
      expect(stopped.nodes.at(-1)).toMatchObject({
        kind: 'notice',
        text: shell.description,
        ended: { taskId: shell.id, status: 'stopped' },
      });
      unsubscribe();
      await host.stop(id);
    },
    timeout * 2,
  );
  test.skipIf(recording || !available)(
    'a shell the agent gave no description is named for being one, never by its raw command',
    async () => {
      // Claude names such a shell by its command; this replays the recording as if the agent had left it out.
      const undescribed = loadCassettes(name).map(
        (cassette) =>
          JSON.parse(JSON.stringify(cassette).replaceAll('Sleep 600 seconds in background', 'sleep 600')) as Cassette,
      );
      const cwd = repo();
      const host = new ChatHost({ spawnProcess: replayingSpawn(undescribed) });
      const unsubscribe = approveEverything(host);
      const id = 'pty-background-undescribed';
      await host.start({ id, agent: 'claude', projectPath: cwd, cwd, taskId: null });
      await host.prompt(id, {
        text: 'First use your Bash tool, in the foreground, to run: sleep 8 && echo ready. Then use your Bash tool with run_in_background set to true to run: sleep 600. Do not wait for it. Then reply with only: started',
      });
      const running = await until(
        host,
        id,
        (s) => s.info.status === 'idle' && (s.info.background ?? []).some((task) => task.kind === 'shell'),
        timeout,
      );
      const shell = running.info.background!.find((task) => task.kind === 'shell')!;
      expect(shell.description).toBe('Background command');
      await host.stopBackground(id, shell.id);
      const stopped = await until(host, id, (s) => s.nodes.some((n) => n.kind === 'notice' && n.ended), timeout);
      expect(stopped.nodes.find((n) => n.kind === 'notice' && n.ended)).toMatchObject({ text: 'Background command' });
      unsubscribe();
      await host.stop(id);
    },
    timeout * 2,
  );
});

describe('claude mode', () => {
  const name = 'claude-mode';
  const available = recording || fs.existsSync(cassettePath(name));

  test.skipIf(!available)(
    'a mode picked mid-turn applies when the turn ends, then holds through an effort restart and a reopen',
    async () => {
      const cwd = repo();
      const probe = recording ? await getDriver('claude').probe() : null;
      const host = new ChatHost({
        spawnProcess: recording ? recordingSpawn(name, 'claude', probe?.version) : replayingSpawn(loadCassettes(name)),
      });
      const id = 'pty-mode-claude';
      const replied = (word: string) => (s: ChatSnapshot) =>
        s.info.status === 'idle' && s.nodes.some((n) => n.kind === 'assistant_message' && n.text.includes(word));
      await host.start({ id, agent: 'claude', projectPath: cwd, cwd, taskId: null });

      // Picked while Claude waits on a permission: it cannot take it until the turn is over.
      await host.prompt(id, {
        text: 'Create a file named note.txt containing the word hi, using your file editing tool. Then reply with only: first',
      });
      const asked = await until(host, id, (s) => pendingRequests(s.nodes).length > 0, timeout);
      await host.setMode(id, 'acceptEdits');
      expect(host.snapshot(id)!.info.pendingMode).toBe('acceptEdits');
      expect(host.snapshot(id)!.info.mode).not.toBe('acceptEdits');
      const [request] = pendingRequests(asked.nodes);
      const allow = request.options.find((option) => option.kind === 'allow_once') ?? request.options[0];
      await host.answer(id, request.id, { kind: 'option', optionId: allow.id });
      const first = await until(host, id, (s) => replied('first')(s) && s.info.pendingMode == null, timeout);
      expect(first.info.mode).toBe('acceptEdits');

      await host.setEffort(id, 'high');
      await host.prompt(id, { text: 'Reply with only: second' });
      expect((await until(host, id, replied('second'), timeout)).info.mode).toBe('acceptEdits');

      await host.stop(id);
      await host.start({ id, agent: 'claude', projectPath: cwd, cwd, taskId: null });
      await host.prompt(id, { text: 'Reply with only: third' });
      expect((await until(host, id, replied('third'), timeout)).info.mode).toBe('acceptEdits');
      await host.stop(id);
    },
    timeout * 3,
  );
});

describe('claude given a looser mode mid-turn', () => {
  const name = 'claude-mode-looser';
  const available = recording || fs.existsSync(cassettePath(name));

  test.skipIf(!available)(
    'takes it at once, so what it does next stops asking',
    async () => {
      const cwd = repo();
      const probe = recording ? await getDriver('claude').probe() : null;
      // Claude Code takes a mode mid-turn from a version on, read off the binary as the driver starts.
      const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-claude-bin-'));
      if (!recording) {
        const { version } = loadCassette(name);
        writeFakeExecutable(path.join(bin, 'claude'), `#!/bin/sh\necho "${version}"\n`);
        process.env.PATH = `${bin}:${process.env.PATH}`;
      }
      const host = new ChatHost({
        spawnProcess: recording ? recordingSpawn(name, 'claude', probe?.version) : replayingSpawn(loadCassettes(name)),
      });
      const id = 'pty-mode-looser';
      await host.start({ id, agent: 'claude', projectPath: cwd, cwd, taskId: null, mode: 'default' });
      await host.prompt(id, {
        text: 'Use the Read tool to read the file .git/HEAD. Then create a file named note.txt containing hi with your file editing tool. Then create a file named two.txt containing hi. Then reply with only: done',
      });
      const asked = await until(host, id, (s) => pendingRequests(s.nodes).length > 0, timeout);
      await host.setMode(id, 'acceptEdits');
      expect(host.snapshot(id)!.info).toMatchObject({ mode: 'acceptEdits', pendingMode: null });

      const [request] = pendingRequests(asked.nodes);
      host.answer(id, request.id, { kind: 'option', optionId: 'allow' });
      const done = await until(
        host,
        id,
        (s) => s.info.status === 'idle' && s.nodes.some((n) => n.kind === 'assistant_message' && /done/i.test(n.text)),
        timeout,
      );
      expect(done.nodes.filter((n) => n.kind === 'request')).toHaveLength(1);
      await host.stop(id);
      process.env.PATH = process.env.PATH!.replace(`${bin}:`, '');
    },
    timeout * 2,
  );
});

describe('task chats a chat started', () => {
  const name = 'claude-owned';
  const available = recording || fs.existsSync(cassettePath(name));

  test.skipIf(!available)(
    'start in the mode of the chat that opened them or started their task, a layer down as much as from Chat',
    async () => {
      const cwd = repo();
      const probe = recording ? await getDriver('claude').probe() : null;
      // The starting mode follows the Claude settings it finds, so a replay reads none.
      const configDir = process.env.CLAUDE_CONFIG_DIR;
      if (!recording) process.env.CLAUDE_CONFIG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-claude-config-'));
      const host = new ChatHost({
        spawnProcess: recording ? recordingSpawn(name, 'claude', probe?.version) : replayingSpawn(loadCassettes(name)),
      });
      await host.start({ id: 'pty-chat', agent: 'claude', projectPath: cwd, cwd, taskId: null, mode: 'acceptEdits' });
      host.flush('pty-chat');
      // After a relaunch nothing remembers who started task 7, so the chat that follows it stands in.
      getChatRepo().follow(taskKey(cwd, 7), 'pty-chat');
      await host.stop('pty-chat');

      const owned = await host.start({ id: 'pty-owned', agent: 'claude', projectPath: cwd, cwd, taskId: 7 });
      expect(owned.info.mode).toBe('acceptEdits');
      const other = await host.start({ id: 'pty-other', agent: 'claude', projectPath: cwd, cwd, taskId: 8 });
      expect(other.info.mode).toBe('auto');

      // A chat Chat opens takes its mode, and so does a task that chat starts, a layer down.
      host.openedBy('pty-project', 'pty-chat');
      const project = await host.start({ id: 'pty-project', agent: 'claude', projectPath: cwd, cwd, taskId: null });
      expect(project.info.mode).toBe('acceptEdits');
      host.openedBy(taskKey(cwd, 9), 'pty-project');
      const started = await host.start({ id: 'pty-started', agent: 'claude', projectPath: cwd, cwd, taskId: 9 });
      expect(started.info.mode).toBe('acceptEdits');
      // Its starter's mode, not Chat's.
      host.openedBy(taskKey(cwd, 10), 'pty-other');
      const below = await host.start({ id: 'pty-below', agent: 'claude', projectPath: cwd, cwd, taskId: 10 });
      expect(below.info.mode).toBe('auto');
      for (const id of ['pty-below', 'pty-started', 'pty-project', 'pty-other', 'pty-owned']) await host.stop(id);
      if (configDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
      else process.env.CLAUDE_CONFIG_DIR = configDir;
    },
    timeout,
  );
});

describe('claude subagents', () => {
  const name = 'claude-subagents';
  const available = recording || fs.existsSync(cassettePath(name));

  test.skipIf(!available)(
    'a subagent is finished when it finishes, whether its call waited for it or it ran in the background',
    async () => {
      const cwd = repo();
      const probe = recording ? await getDriver('claude').probe() : null;
      const host = new ChatHost({
        spawnProcess: recording ? recordingSpawn(name, 'claude', probe?.version) : replayingSpawn(loadCassettes(name)),
      });
      const id = 'pty-subagents-claude';
      await host.start({ id, agent: 'claude', projectPath: cwd, cwd, taskId: null });
      await host.prompt(id, {
        text:
          'Launch two subagents with the Agent tool in one message. The first runs normally; the second sets ' +
          'run_in_background to true. Each must use no tools and reply with only: ok. Do not wait for the ' +
          'background one; reply with only: launched',
      });
      const done = await until(
        host,
        id,
        (s) => {
          const subagents = s.nodes.filter((n) => n.kind === 'subagent');
          return s.info.status === 'idle' && subagents.length === 2 && subagents.every((n) => n.status === 'completed');
        },
        timeout * 2,
      );
      expect(done.nodes.filter((n) => n.kind === 'subagent')).toHaveLength(2);
      await host.stop(id);
    },
    timeout * 3,
  );
});

describe('claude skills', () => {
  const name = 'claude-skills';
  const available = recording || fs.existsSync(cassettePath(name));

  test.skipIf(!available)(
    'a skill reads as one step named after it, and one that forks an agent as that agent',
    async () => {
      const cwd = repo();
      const skill = (skillName: string, frontmatter: string) => {
        const dir = path.join(cwd, '.claude', 'skills', skillName);
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(
          path.join(dir, 'SKILL.md'),
          `---\nname: ${skillName}\ndescription: Replies ok.\n${frontmatter}---\n\nUse no tools. Reply with only: ok\n`,
        );
      };
      skill('say-ok', '');
      skill('fork-ok', 'context: fork\n');
      const probe = recording ? await getDriver('claude').probe() : null;
      const host = new ChatHost({
        spawnProcess: recording ? recordingSpawn(name, 'claude', probe?.version) : replayingSpawn(loadCassettes(name)),
      });
      const stop = approveEverything(host);
      const id = 'pty-skills-claude';
      await host.start({ id, agent: 'claude', projectPath: cwd, cwd, taskId: null });
      await host.prompt(id, {
        text:
          'Use the Skill tool to run the skill say-ok, then use the Skill tool to run the skill fork-ok. ' +
          'Then reply with only: done',
      });
      const done = await until(
        host,
        id,
        (s) => s.info.status === 'idle' && s.nodes.some((n) => n.kind === 'subagent' && n.status === 'completed'),
        timeout * 2,
      );

      const calls = done.nodes.filter((n): n is ToolCallNode => n.kind === 'tool_call' && n.name === 'Skill');
      expect(calls.map((call) => [call.title, call.tool])).toEqual([
        ['/say-ok', 'other'],
        ['/fork-ok', 'subagent'],
      ]);
      const agents = done.nodes.filter((n) => n.kind === 'subagent');
      expect(agents.map((agent) => agent.parentId)).toEqual([calls[1].id]);
      expect(done.nodes.filter((n) => n.kind === 'user_message')).toHaveLength(1);
      stop();
      await host.stop(id);
    },
    timeout * 3,
  );
});

describe('a chat reopened after its agent is gone', () => {
  test('settles the work that was still running: a launched subagent as done, the rest as stopped', async () => {
    const cwd = repo();
    const id = 'pty-settle';
    const info = {
      id,
      agent: 'acp',
      agentSessionId: null,
      projectPath: cwd,
      cwd,
      worktreePath: null,
      sandbox: null,
      taskId: null,
      status: 'running',
      capabilities: NO_CAPABILITIES,
      models: [],
      efforts: [],
      modes: [],
      commands: [],
    };
    const tool = (nodeId: string, status: ToolCallNode['status'], kind: ToolCallNode['tool']): ToolCallNode => ({
      id: nodeId,
      kind: 'tool_call',
      parentId: null,
      createdAt: 0,
      tool: kind,
      name: kind,
      title: nodeId,
      input: {},
      files: [],
      status,
    });
    const nodes: ChatNode[] = [
      tool('launched', 'completed', 'subagent'),
      { id: 'background', kind: 'subagent', parentId: 'launched', createdAt: 0, title: 'b', status: 'running' },
      tool('waiting', 'running', 'subagent'),
      { id: 'foreground', kind: 'subagent', parentId: 'waiting', createdAt: 0, title: 'f', status: 'running' },
      tool('read', 'completed', 'read'),
    ];
    const now = new Date().toISOString();
    getChatRepo().save(
      {
        id,
        project_path: cwd,
        task_id: null,
        cwd,
        worktree_path: null,
        agent: 'acp',
        agent_session_id: null,
        sandbox: null,
        role: 'card',
        info: JSON.stringify(info),
        seq: 7,
        created_at: now,
        updated_at: now,
      },
      nodes.map((node, position) => ({ nodeId: node.id, position, body: JSON.stringify(node) })),
      [],
    );

    const host = new ChatHost();
    const snapshot = await host.start({ id, agent: 'acp', projectPath: cwd, cwd, taskId: null });
    const status = (nodeId: string) => (snapshot.nodes.find((n) => n.id === nodeId) as { status: string }).status;
    expect(status('background')).toBe('completed');
    expect(status('waiting')).toBe('interrupted');
    expect(status('foreground')).toBe('interrupted');
    expect(status('read')).toBe('completed');
    expect(snapshot.seq).toBeGreaterThan(7);
    await host.stop(id);
  });
});
