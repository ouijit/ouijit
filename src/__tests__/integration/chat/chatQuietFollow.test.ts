/**
 * Which turn ends wake a follower, through the real router and host, with a
 * project chat and a worker replaying a recorded Claude. Re-record with
 * `RECORD_CASSETTES=1` and Claude signed in.
 */
import { describe, test, expect, vi, beforeAll, afterAll } from 'vitest';
import { execSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { BrowserWindow } from 'electron';
import { startHookServer, stopHookServer, CLI_REFERENCE } from '../../../hookServer';
import { getApiPort } from '../../../apiPort';
import { getCliReferencePath } from '../../../cliReferencePath';
import { issueToken } from '../../../apiAuth';
import { _resetCacheForTesting, getChatRepo, setGlobalSetting } from '../../../db';
import { chatHost } from '../../../chat/host';
import { installHomeChatWakes } from '../../../chat/wake';
import { homeChatState, installHomeChat } from '../../../chat/homeChat';
import { getDriver } from '../../../chat/drivers';
import { HOME_CHAT_SETTING_KEYS } from '../../../chat/preferences';
import type { ChatSnapshot, UserMessageNode } from '../../../chat/model';
import { loadCassette, loadCassettes, recording, recordingSpawn, replayingSpawn } from './cassette';

vi.mock('../../../ptyManager', () => ({
  getActiveSessions: () => [],
  isPtyActive: () => false,
  callerTerminal: (ptyId: string) => ptyId,
  getPtySpawnContext: () => null,
  getPtyTaskContext: () => null,
}));

const window = { isDestroyed: () => false, webContents: { send: () => {} } } as unknown as BrowserWindow;

const CASSETTE = 'chat-quiet-follow-claude';
const LEAD = 'pty-lead';
const WORKER = 'pty-watcher';
const timeout = recording ? 240_000 : 15_000;
const originalPath = process.env.PATH;
let token: string;

async function api(method: string, route: string, body?: Record<string, unknown>) {
  const res = await fetch(`http://127.0.0.1:${getApiPort()}/api/${route}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body && { 'Content-Type': 'application/json' }) },
    ...(body && { body: JSON.stringify(body) }),
  });
  const json = (await res.json()) as { data?: unknown; error?: string };
  return { status: res.status, data: json.data, error: json.error };
}

async function until(id: string, done: (snapshot: ChatSnapshot) => boolean): Promise<ChatSnapshot> {
  const started = Date.now();
  for (;;) {
    const snapshot = chatHost.snapshot(id)!;
    if (done(snapshot)) return snapshot;
    if (Date.now() - started > timeout) throw new Error(`timed out on ${id}; status ${snapshot.info.status}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

const wakes = (id: string) =>
  chatHost
    .snapshot(id)!
    .nodes.filter((n): n is UserMessageNode => n.kind === 'user_message' && n.wake === true)
    .map((n) => n.text);
const replies = (snapshot: ChatSnapshot) => snapshot.nodes.filter((n) => n.kind === 'assistant_message').length;
const settled = (turns: number) => (s: ChatSnapshot) => s.info.status === 'idle' && replies(s) >= turns;
const quietly = () => new Promise((resolve) => setTimeout(resolve, 300));

beforeAll(async () => {
  _resetCacheForTesting();
  fs.mkdirSync(path.dirname(getCliReferencePath()), { recursive: true });
  fs.writeFileSync(getCliReferencePath(), CLI_REFERENCE);
  if (!recording) {
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-agents-'));
    fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\necho "${loadCassette(CASSETTE).version}"\n`, {
      mode: 0o755,
    });
    process.env.PATH = `${bin}:${originalPath}`;
    process.env.CLAUDE_CONFIG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-claude-'));
  }
  const probe = recording ? await getDriver('claude').probe() : null;
  chatHost._setOptionsForTesting({
    spawnProcess: recording
      ? recordingSpawn(CASSETTE, 'claude', probe?.version)
      : replayingSpawn(loadCassettes(CASSETTE)),
  });
  await setGlobalSetting(
    HOME_CHAT_SETTING_KEYS.wake,
    JSON.stringify({ turnEnded: true, asked: true, taskMoved: true, hookFailed: true }),
  );
  installHomeChatWakes();
  installHomeChat();
  await startHookServer(window);
});

afterAll(async () => {
  await chatHost.stopAll();
  await stopHookServer();
  process.env.PATH = originalPath;
  delete process.env.CLAUDE_CONFIG_DIR;
});

describe('a quiet follow', () => {
  test(
    'stays followed but hears only the turns that read its own messages, and a worker reporting back does not follow its lead',
    async () => {
      const repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-quiet-')));
      execSync('git init -q', { cwd: repo });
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
      await start(LEAD, 'Lead', 'noted');
      await until(LEAD, (s) => s.info.status === 'idle');
      await start(WORKER, 'Watcher', 'done');
      await until(WORKER, (s) => s.info.status === 'idle');

      token = issueToken(LEAD, 'host');
      expect((await api('PUT', `following/chats/${WORKER}`, { quiet: true })).status).toBe(200);
      expect((await api('GET', 'following')).data).toEqual([
        { chat: WORKER, label: 'Watcher', status: 'idle', quiet: true },
      ]);
      expect((await homeChatState()).following[LEAD]).toEqual([
        { chat: WORKER, projectPath: repo, label: 'Watcher', quiet: true },
      ]);

      // A turn nobody following sent, as a timer's, ends untold.
      await chatHost.prompt(WORKER, { text: 'Tick.' });
      await until(WORKER, settled(1));
      await quietly();
      expect(wakes(LEAD)).toEqual([]);

      // Its lead's message keeps the follow quiet, and the turn that reads it is told.
      expect((await api('POST', `chats/${WORKER}/messages`, { text: 'Status?' })).status).toBe(200);
      expect(getChatRepo().isQuiet(WORKER)).toBe(true);
      await until(WORKER, settled(2));
      await until(LEAD, settled(1));
      expect(wakes(LEAD)).toEqual([`Ouijit: Watcher, chat ${WORKER}, finished its turn.`]);

      // The worker messaging its lead reports back: it does not follow the lead, so the lead's turns wake nobody.
      token = issueToken(WORKER, 'host');
      expect((await api('POST', `chats/${LEAD}/messages`, { text: 'All green.' })).status).toBe(200);
      expect(getChatRepo().follower(LEAD)).toBeNull();
      await until(LEAD, settled(2));
      await quietly();
      expect(wakes(WORKER)).toEqual([]);

      // Followed again without --quiet, every turn is told once more.
      token = issueToken(LEAD, 'host');
      expect((await api('PUT', `following/chats/${WORKER}`, {})).status).toBe(200);
      expect(getChatRepo().isQuiet(WORKER)).toBe(false);
      await chatHost.prompt(WORKER, { text: 'Tick.' });
      await until(WORKER, settled(3));
      await until(LEAD, settled(3));
      expect(wakes(LEAD)).toHaveLength(2);
    },
    timeout * 4,
  );
});
