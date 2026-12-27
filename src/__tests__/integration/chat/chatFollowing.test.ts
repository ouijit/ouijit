/**
 * Who hears about a chat's work, through the real router and host, with a
 * project chat and a worker replaying a recorded Claude. Re-record with
 * `RECORD_CASSETTES=1` and Claude signed in.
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
import {
  _resetCacheForTesting,
  createTask,
  getAutomationRepo,
  getChatRepo,
  setGlobalSetting,
  setTaskRun,
} from '../../../db';
import { chatHost } from '../../../chat/host';
import { installHomeChatWakes, onChatWanted } from '../../../chat/wake';
import { homeChatState, installHomeChat } from '../../../chat/homeChat';
import { getDriver } from '../../../chat/drivers';
import { automationKey, HOME_CHAT_SETTING_KEYS, taskKey, UNTITLED_CHAT } from '../../../chat/preferences';
import { createAutomation } from '../../../automations/service';
import { setAutomationsRoot } from '../../../paths';
import { hierarchy } from '../../../components/orchestration/graph';
import { _resetOrchestrationForTesting, unwatch, watch } from '../../../orchestration/service';
import type { ChatSnapshot, UserMessageNode } from '../../../chat/model';
import { loadCassette, loadCassettes, recording, recordingSpawn, replayingSpawn } from './cassette';
import { writeFakeExecutable } from '../../fakeExecutable';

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
const TASK_CHAT = 'pty-task-chat';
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
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const wakes = (snapshot: ChatSnapshot) =>
  snapshot.nodes.filter((n): n is UserMessageNode => n.kind === 'user_message' && n.wake === true).map((n) => n.text);
const replies = (snapshot: ChatSnapshot) => snapshot.nodes.filter((n) => n.kind === 'assistant_message').length;
const settled = (turns: number) => (s: ChatSnapshot) => s.info.status === 'idle' && replies(s) >= turns;

beforeAll(async () => {
  _resetCacheForTesting();
  fs.mkdirSync(path.dirname(getCliReferencePath()), { recursive: true });
  fs.writeFileSync(getCliReferencePath(), CLI_REFERENCE);
  if (!recording) {
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-agents-'));
    writeFakeExecutable(path.join(bin, 'claude'), `#!/bin/sh\necho "${loadCassette(CASSETTE).version}"\n`);
    process.env.PATH = `${bin}:${originalPath}`;
    process.env.CLAUDE_CONFIG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-claude-'));
  }
  const probe = recording ? await getDriver('claude').probe() : null;
  chatHost._setOptionsForTesting({
    spawnProcess: recording
      ? recordingSpawn(CASSETTE, 'claude', probe?.version)
      : replayingSpawn(loadCassettes(CASSETTE)),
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
  setAutomationsRoot(null);
  process.env.PATH = originalPath;
  delete process.env.CLAUDE_CONFIG_DIR;
});

describe('following', () => {
  test(
    'whoever last set a chat work hears what happens to it, and of a message it never read; a project chat as much as Chat',
    async () => {
      const repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-following-')));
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
      await start(PROJECT_CHAT, 'App', 'noted');
      await until(PROJECT_CHAT, (s) => s.info.status === 'idle');
      await start(WORKER, UNTITLED_CHAT, 'done');
      await until(WORKER, (s) => s.info.status === 'idle');

      // A chat with no task is named by the first thing it is asked, as Chat's conversations are.
      const title = loadCassette('title-claude').entries.at(-1)!.line;
      await chatHost.prompt(WORKER, { text: 'Hello.', typed: true });
      await until(WORKER, (s) => settled(1)(s) && s.info.label === title);

      // A project chat that messages a worker follows it, and is told when its turn ends.
      token = issueToken(PROJECT_CHAT, 'host');
      expect((await api('POST', `chats/${WORKER}/messages`, { text: 'Begin.' })).status).toBe(200);
      expect(((await api('GET', 'following')).data as { chat: string }[]).map((f) => f.chat)).toEqual([WORKER]);
      await until(WORKER, settled(2));
      const told = await until(PROJECT_CHAT, settled(1));
      expect(wakes(told)).toEqual([`Ouijit: ${title}, chat ${WORKER}, finished its turn.`]);
      // The transcript shows that news as a line under the worker's icon, its name left to the icon.
      const news = told.nodes.find((n): n is UserMessageNode => n.kind === 'user_message' && n.wake === true)!;
      expect(news.notes).toEqual([{ kind: 'event', text: `${title} finished its turn`, who: title, subject: WORKER }]);
      // The project chat reports the worker's turn, so that turn ends without a sound; the news it is told does not.
      expect(chatHost.snapshot(WORKER)!.info.quiet).toBe(true);
      expect(told.info.quiet).toBe(false);

      // Set work by a terminal, the worker is the terminal's: the project chat is told so once, and nothing after.
      token = issueToken('pty-terminal', 'host');
      expect((await api('POST', `chats/${WORKER}/messages`, { text: 'Again.' })).status).toBe(200);
      await until(WORKER, settled(3));
      expect(chatHost.snapshot(WORKER)!.info.quiet).toBe(false);
      const handedOver = await until(PROJECT_CHAT, settled(2));
      expect(wakes(handedOver).at(-1)).toBe(
        `Ouijit: a terminal set ${title} (chat ${WORKER}) work and follows it now. You won't hear from it again unless you message it.`,
      );
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(wakes(chatHost.snapshot(PROJECT_CHAT)!)).toHaveLength(2);
      // Only a chat can follow.
      expect((await api('GET', 'following')).status).toBe(403);

      // A project chat follows a task in its project, and is told when the task changes column.
      token = issueToken(PROJECT_CHAT, 'host');
      await createTask(repo, 1, 'Fix auth', { status: 'todo' });
      const inRepo = `?project=${encodeURIComponent(repo)}`;
      expect((await api('PUT', `following/tasks/1${inRepo}`, {})).status).toBe(200);
      // What it follows is its own, for the bar above its composer.
      expect((await homeChatState()).following[PROJECT_CHAT]).toEqual([{ projectPath: repo, taskNumber: 1 }]);
      const move = async (status: string) => {
        token = issueToken('pty-terminal', 'host');
        expect((await api('PATCH', `tasks/1/status${inRepo}`, { status })).status).toBe(200);
      };
      await move('in_review');
      const moved = await until(PROJECT_CHAT, settled(3));
      expect(wakes(moved).at(-1)).toBe(
        `Ouijit: Fix auth (T-1 in ${path.basename(repo)}) moved from To do to In review.`,
      );

      // Not running, it is asked for, and takes the news once started again.
      await chatHost.stop(PROJECT_CHAT);
      const wanted: string[] = [];
      const stopListening = onChatWanted((id) => wanted.push(id));
      await move('in_progress');
      await until(PROJECT_CHAT, () => wanted.includes(PROJECT_CHAT));
      stopListening();
      await start(PROJECT_CHAT, 'App', 'noted');
      const resumed = await until(PROJECT_CHAT, settled(4));
      expect(wakes(resumed).at(-1)).toBe(
        `Ouijit: Fix auth (T-1 in ${path.basename(repo)}) moved from In review to In progress.`,
      );

      // A task's chat ends with its task, which says so; a message it had not read yet is told back to who sent it.
      await chatHost.start({
        id: TASK_CHAT,
        agent: 'claude',
        projectPath: repo,
        cwd: repo,
        taskId: 1,
        label: 'Fix auth',
      });
      await until(TASK_CHAT, (s) => s.info.status === 'idle');
      await chatHost.prompt(TASK_CHAT, { text: 'Write the numbers from 1 to 400, one per line, and nothing else.' });
      await until(TASK_CHAT, (s) => replies(s) > 0);
      token = issueToken(PROJECT_CHAT, 'host');
      expect((await api('POST', `chats/${TASK_CHAT}/messages`, { text: 'Also check the docs.' })).status).toBe(200);
      token = issueToken('pty-terminal', 'host');
      expect(await api('PATCH', `tasks/1/status${inRepo}`, { status: 'done', hookMode: 'skip' })).toMatchObject({
        data: { endedChats: [TASK_CHAT] },
      });
      await chatHost.stop(TASK_CHAT);
      const ended = await until(
        PROJECT_CHAT,
        (s) => s.info.status === 'idle' && wakes(s).some((wake) => wake.includes('ended before reading')),
      );
      expect(wakes(ended).join('\n')).toContain(
        `Fix auth (T-1 in ${path.basename(repo)}), chat ${TASK_CHAT}, ended before reading your message "Also check the docs.". Nothing is working on it. Its task is done.`,
      );
      token = issueToken(PROJECT_CHAT, 'host');
      expect((await api('POST', `chats/${TASK_CHAT}/messages`, { text: 'Hello?' })).status).toBe(409);

      // An automation is followed and unfollowed by its id, as a chat is.
      setAutomationsRoot(fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-following-automations-')));
      const sentinel = await createAutomation({
        name: 'PR sentinel',
        agent: 'claude',
        sandbox: 'none',
        triggers: [{ kind: 'endpoint' }],
        instructions: 'Watch the pull requests.',
      });
      token = issueToken(PROJECT_CHAT, 'host');
      const automations = async () =>
        ((await api('GET', 'following')).data as { automation?: string }[]).filter((f) => f.automation);
      expect((await api('PUT', `following/chats/${sentinel.id}`, {})).status).toBe(200);
      expect(await automations()).toEqual([{ automation: sentinel.id, name: 'PR sentinel', status: 'active' }]);
      expect((await api('DELETE', `following/chats/${sentinel.id}`)).status).toBe(200);
      expect(await automations()).toEqual([]);
      expect((await api('PUT', 'following/chats/no-such-thing', {})).status).toBe(404);

      // A task an automation started is drawn under it until a chat follows the task, and again once that chat stops.
      getAutomationRepo().addRun({
        id: 'sentinel-1',
        automation_id: sentinel.id,
        session_id: null,
        trial: 0,
        started_at: 1000,
        ended_at: 2000,
        outcome: 'done',
        summary: null,
        notes_before: '',
        notes_after: null,
        output: null,
        exit_code: null,
        caller_session: null,
        caller_run: null,
        caller_automation: null,
      });
      await createTask(repo, 2, 'Support another agent', { status: 'in_progress' });
      setTaskRun(repo, 2, 'started', 'sentinel-1');
      const drawnUnder = async () => {
        _resetOrchestrationForTesting();
        const snapshot = await watch('overview');
        unwatch('overview');
        return hierarchy(snapshot, Date.now()).nodes.get(`task:${taskKey(repo, 2)}`)?.parent;
      };
      expect(await drawnUnder()).toBe(`auto:${automationKey(sentinel.id)}`);
      expect((await api('PUT', `following/tasks/2${inRepo}`, {})).status).toBe(200);
      expect(await drawnUnder()).toBe(PROJECT_CHAT);
      expect((await api('DELETE', `following/tasks/2${inRepo}`)).status).toBe(200);
      expect(await drawnUnder()).toBe(`auto:${automationKey(sentinel.id)}`);

      // A chat deleted takes what it followed with it.
      token = issueToken(PROJECT_CHAT, 'host');
      expect((await api('PUT', `following/chats/${WORKER}`, {})).status).toBe(200);
      expect(getChatRepo().follower(WORKER)).toBe(PROJECT_CHAT);
      await chatHost.discard(PROJECT_CHAT);
      expect(getChatRepo().follower(WORKER)).toBeNull();

      // Nor does a chat ever follow itself, as earlier versions could record, and then be woken by its own turns.
      getChatRepo().follow(WORKER, WORKER);
      expect(getChatRepo().follower(WORKER)).toBeNull();
    },
    timeout * 4,
  );
});
