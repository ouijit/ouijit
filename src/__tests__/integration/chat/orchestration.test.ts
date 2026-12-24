/**
 * The Overview's live model, through the real router and host, replaying the
 * recorded Claude of `chatFollowing.test.ts` as far as its first wake.
 */
import { describe, test, expect, vi, beforeAll, afterAll } from 'vitest';
import { execSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { startHookServer, stopHookServer, CLI_REFERENCE } from '../../../hookServer';
import { getApiPort } from '../../../apiPort';
import { getCliReferencePath } from '../../../cliReferencePath';
import { issueToken } from '../../../apiAuth';
import { _resetCacheForTesting, createTask, setGlobalSetting } from '../../../db';
import { chatHost } from '../../../chat/host';
import { installHomeChatWakes } from '../../../chat/wake';
import { installHomeChat } from '../../../chat/homeChat';
import { HOME_CHAT_SETTING_KEYS, UNTITLED_CHAT } from '../../../chat/preferences';
import { onPush } from '../../../ipc/helpers';
import { _resetOrchestrationForTesting, renew, unwatch, watch } from '../../../orchestration/service';
import { applyPatch } from '../../../orchestration/patch';
import type { ChatSnapshot } from '../../../chat/model';
import type { OrchestrationMessage, OrchestrationPatch, OrchestrationSnapshot } from '../../../orchestration/types';
import { loadCassette, loadCassettes, replayingSpawn } from './cassette';

vi.mock('../../../ptyManager', () => ({
  getActiveSessions: () => [],
  isPtyActive: () => false,
  callerTerminal: (ptyId: string) => ptyId,
  getPtySpawnContext: () => null,
  getPtyTaskContext: () => null,
}));

const CASSETTE = 'chat-following-claude';
const PROJECT_CHAT = 'pty-project-chat';
const WORKER = 'pty-worker';
const originalPath = process.env.PATH;
let token: string;

async function api(method: string, route: string, body?: Record<string, unknown>) {
  const res = await fetch(`http://127.0.0.1:${getApiPort()}/api/${route}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body && { 'Content-Type': 'application/json' }) },
    ...(body && { body: JSON.stringify(body) }),
  });
  return { status: res.status };
}

async function until<T>(read: () => T | undefined | false, what: string): Promise<T> {
  const started = Date.now();
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() - started > 15_000) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

const replies = (snapshot: ChatSnapshot) => snapshot.nodes.filter((n) => n.kind === 'assistant_message').length;
const settled = (id: string, turns: number) => () => {
  const snapshot = chatHost.snapshot(id)!;
  return snapshot.info.status === 'idle' && replies(snapshot) >= turns && snapshot;
};

beforeAll(async () => {
  _resetCacheForTesting();
  fs.mkdirSync(path.dirname(getCliReferencePath()), { recursive: true });
  fs.writeFileSync(getCliReferencePath(), CLI_REFERENCE);
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-agents-'));
  fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\necho "${loadCassette(CASSETTE).version}"\n`, { mode: 0o755 });
  process.env.PATH = `${bin}:${originalPath}`;
  process.env.CLAUDE_CONFIG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-claude-'));
  chatHost._setOptionsForTesting({
    spawnProcess: replayingSpawn(loadCassettes(CASSETTE)),
    spawnOneShot: replayingSpawn(loadCassettes('title-claude')),
  });
  await setGlobalSetting(
    HOME_CHAT_SETTING_KEYS.wake,
    JSON.stringify({ turnEnded: true, asked: true, taskMoved: true, hookFailed: true }),
  );
  installHomeChatWakes();
  installHomeChat();
  await startHookServer();
});

afterAll(async () => {
  _resetOrchestrationForTesting();
  await chatHost.stopAll();
  await stopHookServer();
  process.env.PATH = originalPath;
  delete process.env.CLAUDE_CONFIG_DIR;
});

describe('the Overview', () => {
  test('is kept current while watched: chats, tasks in flight, follows, and messages both ways', async () => {
    const patches: OrchestrationPatch[] = [];
    const messages: OrchestrationMessage[] = [];
    onPush((channel, args) => {
      if (channel === 'orchestration:patch') patches.push(args[0] as OrchestrationPatch);
      if (channel === 'orchestration:message') messages.push(args[0] as OrchestrationMessage);
    });

    const repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-overview-')));
    execSync('git init -q', { cwd: repo });
    await createTask(repo, 1, 'Fix auth', { status: 'in_review' });
    await createTask(repo, 2, 'Plan', { status: 'todo' });
    await createTask(repo, 3, 'Shipped', { status: 'done' });
    const start = (id: string, label: string, word: string) =>
      chatHost.start({
        id,
        agent: 'claude',
        projectPath: repo,
        cwd: repo,
        taskId: null,
        label,
        instructions: `Reply to every message with only the word: ${word}`,
      });
    await start(PROJECT_CHAT, 'App', 'noted');
    await until(() => chatHost.snapshot(PROJECT_CHAT)!.info.status === 'idle', 'the project chat');
    await start(WORKER, UNTITLED_CHAT, 'done');
    await until(() => chatHost.snapshot(WORKER)!.info.status === 'idle', 'the worker');
    // Nothing is worked out or sent while nobody watches.
    expect(patches).toEqual([]);

    let seen: OrchestrationSnapshot = await watch('panel-a');
    const local = () => seen.parts.find((part) => part.host === 'local')!;
    expect(local().chats.map((chat) => [chat.id, chat.role, chat.projectPath, chat.status])).toEqual([
      [PROJECT_CHAT, 'card', repo, 'idle'],
      [WORKER, 'card', repo, 'idle'],
    ]);
    // Every task in flight, open or not; to-do and done are not.
    expect(local().tasks.map((task) => [task.key, task.name, task.status])).toEqual([
      [`${repo}#1`, 'Fix auth', 'in_review'],
    ]);
    // A second panel shares what the first one started.
    expect((await watch('panel-b')).parts[0].version).toBe(local().version);

    const catchUp = () => {
      for (const patch of patches.splice(0)) seen = applyPatch(seen, patch) ?? seen;
    };
    await chatHost.prompt(WORKER, { text: 'Hello.', typed: true });
    await until(settled(WORKER, 1), 'the first reply');

    // The project chat messages the worker: the packet goes out from it, and it follows the worker now.
    token = issueToken(PROJECT_CHAT, 'host');
    expect((await api('POST', `chats/${WORKER}/messages`, { text: 'Begin.' })).status).toBe(200);
    await until(() => messages.find((m) => m.from === PROJECT_CHAT && m.to === WORKER), 'the message out');
    await until(() => {
      catchUp();
      return local().follows.some((f) => f.subject === WORKER && f.chat === PROJECT_CHAT);
    }, 'the follow');

    // Its turn over, the worker's news goes back up the same line.
    await until(settled(PROJECT_CHAT, 1), 'the wake');
    await until(() => messages.find((m) => m.from === WORKER && m.to === PROJECT_CHAT), 'the message back');

    // What the patches built is what a fresh look sees.
    await new Promise((resolve) => setTimeout(resolve, 400));
    catchUp();
    const fresh = await watch('panel-a');
    expect(local()).toEqual(fresh.parts.find((part) => part.host === 'local'));

    unwatch('panel-a');
    unwatch('panel-b');
    expect(renew('panel-a')).toBe(false);
  });
});
