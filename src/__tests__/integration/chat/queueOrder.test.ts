import { describe, test, expect, beforeAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ChatHost } from '../../../chat/host';
import { _resetCacheForTesting, setGlobalSetting } from '../../../db';
import { CLI_REFERENCE } from '../../../hookServer';
import { getCliReferencePath } from '../../../cliReferencePath';
import type { ChatSnapshot } from '../../../chat/model';

/**
 * An ACP agent, as the protocol has it, with neither steering nor a queue of its own, so every message sent
 * mid-turn waits in Ouijit. It writes down each prompt it is given and ends a turn once `release` appears.
 */
const AGENT = `
const fs = require('fs'), path = require('path');
const dir = process.argv[2];
let pending = null, turn = 0;
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n');
function finish(stopReason) {
  const { id, n, timer } = pending;
  clearInterval(timer);
  pending = null;
  send({ method: 'session/update', params: { sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'reply ' + n } } } });
  send({ id, result: { stopReason } });
}
const input = require('readline').createInterface({ input: process.stdin });
input.on('close', () => process.exit());
input.on('line', (line) => {
  const message = JSON.parse(line);
  if (message.method === 'initialize') send({ id: message.id, result: { protocolVersion: 1, agentCapabilities: {} } });
  else if (message.method === 'session/new') send({ id: message.id, result: { sessionId: 's' } });
  else if (message.method === 'session/prompt') {
    const text = message.params.prompt.filter((block) => block.type === 'text').map((block) => block.text).join('');
    fs.appendFileSync(path.join(dir, 'received'), JSON.stringify(text) + '\\n');
    const release = path.join(dir, 'release');
    pending = { id: message.id, n: ++turn };
    pending.timer = setInterval(() => {
      if (fs.existsSync(release)) {
        fs.rmSync(release);
        finish('end_turn');
      }
    }, 20);
  } else if (message.method === 'session/cancel') {
    if (pending) finish('cancelled');
  } else if (message.id !== undefined) send({ id: message.id, result: {} });
});
`;

let dir: string;

beforeAll(async () => {
  _resetCacheForTesting();
  fs.mkdirSync(path.dirname(getCliReferencePath()), { recursive: true });
  fs.writeFileSync(getCliReferencePath(), CLI_REFERENCE);
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-queue-order-')));
  fs.writeFileSync(path.join(dir, 'agent.js'), AGENT);
  await setGlobalSetting('chat:acpCommand', `${process.execPath} ${path.join(dir, 'agent.js')} ${dir}`);
});

const tokens = (text: string) => text.match(/msg-\d+/g) ?? [];

function received(): string[] {
  const file = path.join(dir, 'received');
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .flatMap((line) => tokens(JSON.parse(line) as string));
}

/** The transcript as the user reads it: who said what, in order. */
function transcript(snapshot: ChatSnapshot): string[] {
  return snapshot.nodes.flatMap((node) =>
    node.kind === 'user_message' ? tokens(node.text) : node.kind === 'assistant_message' ? [node.text] : [],
  );
}

async function until(what: string, check: () => boolean): Promise<void> {
  for (const started = Date.now(); !check();) {
    if (Date.now() - started > 15_000) throw new Error(`never ${what}; the agent has ${received().join(' ')}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** Ends the turn running now, and waits for the agent to be given the next message, if one is due. */
async function endTurn(next?: string): Promise<void> {
  fs.writeFileSync(path.join(dir, 'release'), '');
  await until('ended the turn', () => !fs.existsSync(path.join(dir, 'release')));
  if (next) await until(`given ${next}`, () => received().at(-1) === next);
}

describe('messages sent while a chat works', () => {
  test('reach the agent, and read in the transcript, in the order they were sent: queued, interrupting, and across a restart', async () => {
    const options = { id: 'queue-order', agent: 'acp' as const, projectPath: dir, cwd: dir, taskId: null };
    const host = new ChatHost();
    await host.start(options);
    await host.prompt(options.id, { text: 'msg-1' });
    await until('given msg-1', () => received().at(-1) === 'msg-1');

    await Promise.all(['msg-2', 'msg-3', 'msg-4'].map((text) => host.prompt(options.id, { text })));
    expect(transcript(host.snapshot(options.id)!)).toEqual(['msg-1', 'msg-2', 'msg-3', 'msg-4']);
    await endTurn('msg-2');
    // What still waits stays after what the agent has written, until it is read.
    expect(transcript(host.snapshot(options.id)!)).toEqual(['msg-1', 'reply 1', 'msg-2', 'msg-3', 'msg-4']);
    await endTurn('msg-3');
    await endTurn('msg-4');
    expect(transcript(host.snapshot(options.id)!)).toEqual([
      'msg-1',
      'reply 1',
      'msg-2',
      'reply 2',
      'msg-3',
      'reply 3',
      'msg-4',
    ]);

    // Stopping the turn leaves what was sent before in its place, ahead of what interrupts.
    await Promise.all([
      host.prompt(options.id, { text: 'msg-5' }),
      host.prompt(options.id, { text: 'msg-6' }, 'interrupt'),
      host.prompt(options.id, { text: 'msg-7' }, 'interrupt'),
    ]);
    await until('given msg-5', () => received().at(-1) === 'msg-5');
    await endTurn('msg-6');
    await endTurn('msg-7');
    expect(received()).toEqual(['msg-1', 'msg-2', 'msg-3', 'msg-4', 'msg-5', 'msg-6', 'msg-7']);
    expect(transcript(host.snapshot(options.id)!).filter((line) => line.startsWith('msg-'))).toEqual([
      'msg-1',
      'msg-2',
      'msg-3',
      'msg-4',
      'msg-5',
      'msg-6',
      'msg-7',
    ]);

    // ouid goes with two still waiting; the agent it starts next is given them, in order.
    await Promise.all(['msg-8', 'msg-9'].map((text) => host.prompt(options.id, { text })));
    host.killAll();
    const after = new ChatHost();
    try {
      await after.start(options);
      await until('given msg-8', () => received().at(-1) === 'msg-8');
      await endTurn('msg-9');
      expect(received().slice(-3)).toEqual(['msg-7', 'msg-8', 'msg-9']);
      const read = transcript(after.snapshot(options.id)!).filter((line) => line.startsWith('msg-'));
      expect(read.slice(-3)).toEqual(['msg-7', 'msg-8', 'msg-9']);
    } finally {
      await after.stop(options.id);
    }
  }, 60_000);
});
