import { describe, test, expect, vi, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { startHookServer, stopHookServer, CLI_REFERENCE } from '../../../hookServer';
import { getApiPort } from '../../../apiPort';
import { getCliReferencePath } from '../../../cliReferencePath';
import { issueToken } from '../../../apiAuth';
import { _resetCacheForTesting, getChatRepo, setGlobalSetting } from '../../../db';
import { chatHost } from '../../../chat/host';
import { installHomeChatWakes } from '../../../chat/wake';
import { HOME_CHAT_SETTING_KEYS } from '../../../chat/preferences';
import type { ChatSnapshot } from '../../../chat/model';

vi.mock('../../../ptyManager', () => ({
  getActiveSessions: () => [],
  isPtyActive: () => false,
  callerTerminal: (ptyId: string) => ptyId,
  getPtySpawnContext: () => null,
  getPtyTaskContext: () => null,
}));

/** An ACP agent that answers every prompt at once. */
const AGENT = `
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n');
require('readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const message = JSON.parse(line);
  if (message.method === 'initialize') send({ id: message.id, result: { protocolVersion: 1, agentCapabilities: {} } });
  else if (message.method === 'session/new') send({ id: message.id, result: { sessionId: 's' } });
  else if (message.method === 'session/prompt') {
    send({ method: 'session/update', params: { sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Noted.' } } } });
    send({ id: message.id, result: { stopReason: 'end_turn' } });
  } else if (message.id !== undefined) send({ id: message.id, result: {} });
});
`;

const DIRECTOR = 'pty-director';
const WORKER = 'pty-worker';
const OTHER = 'pty-other';
const HOME = 'home-reports';
let dir: string;

beforeAll(async () => {
  _resetCacheForTesting();
  fs.mkdirSync(path.dirname(getCliReferencePath()), { recursive: true });
  fs.writeFileSync(getCliReferencePath(), CLI_REFERENCE);
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-reports-')));
  fs.writeFileSync(path.join(dir, 'agent.js'), AGENT);
  await setGlobalSetting('chat:acpCommand', `${process.execPath} ${path.join(dir, 'agent.js')}`);
  await setGlobalSetting(
    HOME_CHAT_SETTING_KEYS.wake,
    JSON.stringify({ turnEnded: true, asked: true, taskMoved: true, hookFailed: true }),
  );
  installHomeChatWakes();
  await startHookServer();
});

afterAll(async () => {
  await chatHost.stopAll();
  await stopHookServer();
});

async function send(from: string, to: string, text: string): Promise<void> {
  const res = await fetch(`http://127.0.0.1:${getApiPort()}/api/chats/${to}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${issueToken(from, 'host')}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ text }),
  });
  expect(res.status).toBe(200);
}

async function follow(by: string, chat: string): Promise<void> {
  const res = await fetch(`http://127.0.0.1:${getApiPort()}/api/following/chats/${chat}`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${issueToken(by, 'host')}`, 'Content-Type': 'application/json' },
    body: '{}',
  });
  expect(res.status).toBe(200);
}

const replies = (s: ChatSnapshot) => s.nodes.filter((n) => n.kind === 'assistant_message').length;

async function settled(id: string, turns: number): Promise<ChatSnapshot> {
  for (const started = Date.now(); ;) {
    const snapshot = chatHost.snapshot(id)!;
    if (snapshot.info.status === 'idle' && replies(snapshot) >= turns) return snapshot;
    if (Date.now() - started > 15_000) throw new Error(`${id} never settled`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe('a message back to the chat that directs the sender', () => {
  test('reports without following it, so the director keeps its worker and the worker hears nothing of it; and older such follows go', async () => {
    const start = (id: string, role: 'card' | 'home' = 'card') =>
      chatHost.start({ id, agent: 'acp', projectPath: dir, cwd: dir, taskId: null, role });
    await Promise.all([start(DIRECTOR), start(WORKER), start(OTHER), start(HOME, 'home')]);
    const repo = getChatRepo();

    await send(DIRECTOR, WORKER, 'Look into the flake.');
    await settled(WORKER, 1);
    expect(repo.follower(WORKER)).toBe(DIRECTOR);

    await send(WORKER, DIRECTOR, 'It was a race in the build.');
    await settled(DIRECTOR, 1);
    expect(repo.follower(WORKER)).toBe(DIRECTOR);
    expect(repo.follower(DIRECTOR)).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(chatHost.snapshot(WORKER)!.nodes.some((n) => n.kind === 'user_message' && n.wake)).toBe(false);

    // One of Chat's conversations works for the user: a report to it, or asking to follow it, follows nothing.
    await send(WORKER, HOME, 'Done with the flake.');
    await settled(HOME, 1);
    await follow(OTHER, HOME);
    expect(repo.follower(HOME)).toBeNull();

    // Messaging a chat that directs nobody here still sets it work.
    await send(WORKER, OTHER, 'Check the docs too.');
    expect(repo.follower(OTHER)).toBe(WORKER);

    // Follows earlier versions took from reports are dropped as Ouijit starts.
    repo.follow(HOME, WORKER);
    repo.follow(DIRECTOR, WORKER);
    repo.dropReports();
    expect(repo.allFollowing()).toEqual([
      { chatId: DIRECTOR, subject: WORKER },
      { chatId: WORKER, subject: OTHER },
    ]);
  });
});
