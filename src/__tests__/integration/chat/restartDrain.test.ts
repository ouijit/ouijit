import { test, expect, vi, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { _resetCacheForTesting, setGlobalSetting } from '../../../db';
import { chatHost } from '../../../chat/host';
import { holdQueues } from '../../../chat/promptDelivery';
import { cancelRestart, drainChats } from '../../../ouid/drain';

vi.mock('../../../ptyManager', () => ({
  DOWN_GRACE_MS: 1000,
  getActiveSessions: () => [],
  isPtyActive: () => false,
  callerTerminal: (ptyId: string) => ptyId,
  getPtySpawnContext: () => null,
  getPtyTaskContext: () => null,
}));

/** An ACP agent that writes down each prompt it is given and ends its turn a moment later. */
const AGENT = `
const fs = require('fs');
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n');
require('readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const message = JSON.parse(line);
  if (message.method === 'initialize') send({ id: message.id, result: { protocolVersion: 1, agentCapabilities: {} } });
  else if (message.method === 'session/new') send({ id: message.id, result: { sessionId: 's' } });
  else if (message.method === 'session/prompt') {
    const said = message.params.prompt.map((block) => block.text ?? '').join('').split(/[\\n>]/).at(-1);
    fs.appendFileSync(process.argv[2], said + '\\n');
    setTimeout(() => send({ id: message.id, result: { stopReason: 'end_turn' } }), 200);
  } else if (message.id !== undefined) send({ id: message.id, result: {} });
});
`;

const CHAT = 'pty-draining';
let dir: string;
let received: string;

beforeAll(async () => {
  _resetCacheForTesting();
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-restart-drain-')));
  received = path.join(dir, 'received');
  fs.writeFileSync(received, '');
  fs.writeFileSync(path.join(dir, 'agent.js'), AGENT);
  await setGlobalSetting('chat:acpCommand', `${process.execPath} ${path.join(dir, 'agent.js')} ${received}`);
});

afterAll(async () => {
  await chatHost.stopAll();
});

const prompts = () => fs.readFileSync(received, 'utf8').split('\n').filter(Boolean);
const sent = () =>
  chatHost
    .snapshot(CHAT)!
    .nodes.filter((n) => n.kind === 'user_message')
    .map((n) => [n.text, n.delivery, n.held]);

async function until(what: string, done: () => boolean): Promise<void> {
  for (const started = Date.now(); !done();) {
    if (Date.now() - started > 15_000) throw new Error(`never: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test('a message queued behind the turn a restart waits on is left for the next ouid to send, or sent if the restart is called off', async () => {
  await chatHost.start({ id: CHAT, agent: 'acp', projectPath: dir, cwd: dir, taskId: null });
  await chatHost.prompt(CHAT, { text: 'msg-1' });
  await chatHost.prompt(CHAT, { text: 'msg-2' });
  const calledOff = drainChats();
  expect(cancelRestart()).toBe(true);
  expect(await calledOff).toBe(false);
  await until('msg-2 is answered', () => prompts().length === 2 && chatHost.snapshot(CHAT)!.info.status === 'idle');
  expect(prompts()).toEqual(['msg-1', 'msg-2']);

  await chatHost.prompt(CHAT, { text: 'msg-3' });
  await chatHost.prompt(CHAT, { text: 'msg-4' });
  expect(await drainChats()).toBe(true);
  expect(prompts()).toEqual(['msg-1', 'msg-2', 'msg-3']);
  expect(sent().at(-1)).toEqual(['msg-4', 'queued', true]);

  // The next ouid, a process of its own, holds nothing back.
  chatHost.killAll();
  holdQueues(false);
  await chatHost.start({ id: CHAT, agent: 'acp', projectPath: dir, cwd: dir, taskId: null });
  await until('msg-4 reaches the agent', () => prompts().length === 4);
  await until('msg-4 is answered', () => chatHost.snapshot(CHAT)!.info.status === 'idle');
  expect(prompts().at(-1)).toBe('msg-4');
  expect(sent()).toEqual([
    ['msg-1', 'prompt', undefined],
    ['msg-2', 'prompt', undefined],
    ['msg-3', 'prompt', undefined],
    ['msg-4', 'prompt', undefined],
  ]);
});
