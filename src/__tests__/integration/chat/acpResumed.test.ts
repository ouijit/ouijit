import { test, expect, vi, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { _resetCacheForTesting, setGlobalSetting } from '../../../db';
import { chatHost } from '../../../chat/host';
import type { ChatSnapshot } from '../../../chat/model';

vi.mock('../../../ptyManager', () => ({
  getActiveSessions: () => [],
  isPtyActive: () => false,
  callerTerminal: (ptyId: string) => ptyId,
  getPtySpawnContext: () => null,
  getPtyTaskContext: () => null,
}));

/** An ACP agent that cannot load an old conversation, and answers each prompt with its text and one tool call. */
const AGENT = `
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n');
const update = (update) => send({ method: 'session/update', params: { sessionId: 's', update } });
require('readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const message = JSON.parse(line);
  if (message.method === 'initialize') send({ id: message.id, result: { protocolVersion: 1, agentCapabilities: {} } });
  else if (message.method === 'session/new') send({ id: message.id, result: { sessionId: 's' } });
  else if (message.method === 'session/prompt') {
    const said = message.params.prompt.map((block) => block.text ?? '').join('').split(/[\\n>]/).at(-1);
    update({ sessionUpdate: 'tool_call', toolCallId: 'call-1', title: 'echo ' + said, kind: 'execute', status: 'completed' });
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Heard ' + said } });
    send({ id: message.id, result: { stopReason: 'end_turn' } });
  } else if (message.id !== undefined) send({ id: message.id, result: {} });
});
`;

const CHAT = 'pty-resumed';
let dir: string;

beforeAll(async () => {
  _resetCacheForTesting();
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-acp-resumed-')));
  fs.writeFileSync(path.join(dir, 'agent.js'), AGENT);
  await setGlobalSetting('chat:acpCommand', `${process.execPath} ${path.join(dir, 'agent.js')}`);
});

afterAll(async () => {
  await chatHost.stopAll();
});

async function say(text: string): Promise<ChatSnapshot> {
  await chatHost.prompt(CHAT, { text });
  for (const started = Date.now(); ;) {
    const snapshot = chatHost.snapshot(CHAT)!;
    const heard = snapshot.nodes.some((n) => n.kind === 'assistant_message' && n.text.endsWith(text));
    if (snapshot.info.status === 'idle' && heard) return snapshot;
    if (Date.now() - started > 15_000) throw new Error('the chat never settled');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test('a chat whose agent started again over a fresh conversation keeps every earlier reply and tool call', async () => {
  const start = () => chatHost.start({ id: CHAT, agent: 'acp', projectPath: dir, cwd: dir, taskId: null });
  await start();
  await say('one');
  await chatHost.stop(CHAT);
  await start();
  const { nodes } = await say('two');

  expect(
    nodes
      .filter((n) => n.kind !== 'notice')
      .map((n) => [n.kind, 'text' in n ? n.text : 'title' in n ? n.title : undefined]),
  ).toEqual([
    ['user_message', 'one'],
    ['tool_call', 'echo one'],
    ['assistant_message', 'Heard one'],
    ['user_message', 'two'],
    ['tool_call', 'echo two'],
    ['assistant_message', 'Heard two'],
  ]);
});

test('a chat whose agent lists no reasoning effort does not offer /effort', async () => {
  await chatHost.start({ id: 'pty-no-effort', agent: 'acp', projectPath: dir, cwd: dir, taskId: null });
  const names = chatHost.snapshot('pty-no-effort')!.info.commands.map((command) => command.name);
  expect(names).toContain('clear');
  expect(names).not.toContain('effort');
});
