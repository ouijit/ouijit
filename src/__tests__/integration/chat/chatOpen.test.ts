/**
 * `ouijit chat open`: a new chat on a task already under way, opened through
 * the same renderer path as the task menu's New chat, and followed by Chat
 * when Chat is the one asking.
 */
import { describe, test, expect, vi, beforeAll, afterAll } from 'vitest';
import { execSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Readable } from 'node:stream';
import { Command } from 'commander';
import { registerChatCommands } from '../../../cli/commands/chat';
import { startHookServer, stopHookServer, CLI_REFERENCE } from '../../../hookServer';
import { getApiPort } from '../../../apiPort';
import { getCliReferencePath } from '../../../cliReferencePath';
import { initCliPanels } from '../../../cliPanels';
import { invoke, onPush } from '../../../ipc/helpers';
import { issueToken } from '../../../apiAuth';
import { _resetCacheForTesting, createTask, getChatRepo, setGlobalSetting } from '../../../db';
import { chatHost } from '../../../chat/host';
import { homeChatDir, installHomeChat, startHomeChat } from '../../../chat/homeChat';
import { sandboxCliAccessSettingKey } from '../../../sandbox/types';
import { HOME_CHAT_SETTING_KEYS } from '../../../chat/preferences';
import { CONTINUATION_BUDGET_CHARS } from '../../../chat/continuation';
import { NO_CAPABILITIES, type ChatNode } from '../../../chat/model';
import type { ActiveSession } from '../../../ptyManager';
import type { CliTerminalOp, CliTerminalResponse } from '../../../types';
import { loadCassette, loadCassettes, replayingSpawn } from './cassette';
import { writeFakeExecutable } from '../../fakeExecutable';
import { tokenFile } from '../../tokenFile';

const { sessions, dataDir } = vi.hoisted(() => ({
  sessions: [] as ActiveSession[],
  dataDir: { path: '' },
}));

vi.mock('electron', () => ({
  app: { getPath: () => dataDir.path, isReady: () => true, getLocale: () => 'en-US' },
  safeStorage: { isEncryptionAvailable: () => false },
}));

// The chat the renderer opens runs as a card session on its task, as a real one would.
vi.mock('../../../ptyManager', () => ({
  getActiveSessions: () => sessions,
  isPtyActive: (ptyId: string) => sessions.some((s) => s.ptyId === ptyId),
  callerTerminal: (ptyId: string) => ptyId,
  getPtySpawnContext: () => null,
  getPtyTaskContext: (ptyId: string) => {
    const session = sessions.find((s) => s.ptyId === ptyId);
    return session?.taskId != null ? { projectPath: session.projectPath, taskId: session.taskId } : null;
  },
}));

const CASSETTE = 'home-chat-claude';
const originalPath = process.env.PATH;
const opened: CliTerminalOp[] = [];
let repo: string;
let chat: string;
let projectChat: string;

/**
 * The renderer end: an open with chat options becomes a chat card on the task,
 * and one without a task a chat on the project, whose session runs as the card's would.
 */
onPush((channel, [arg]) => {
  if (channel !== 'cli:terminal-op') return;
  const op = arg as CliTerminalOp;
  opened.push(op);
  const ptyId = op.chat!.id!;
  sessions.push({ ptyId, projectPath: op.projectPath!, command: '', label: 'Chat', taskId: op.taskNumber });
  const card =
    op.taskNumber === undefined || getChatRepo().get(ptyId)
      ? chatHost.start({
          id: ptyId,
          agent: 'claude',
          projectPath: repo,
          cwd: repo,
          taskId: op.taskNumber ?? null,
          eager: true,
          ...(op.chat?.model && { model: op.chat.model }),
        })
      : Promise.resolve();
  const reply: CliTerminalResponse = { ok: true, ptyId };
  void card.then(() => invoke('cli-terminals:respond', [op.requestId, reply]));
});

/** A task chat as Ouijit stored it once its agent had gone. */
function storedChat(id: string, taskId: number, nodes: ChatNode[]): void {
  const now = new Date().toISOString();
  const cwd = path.join(repo, 'wt');
  const info = {
    id,
    role: 'card',
    agent: 'claude',
    projectPath: repo,
    cwd,
    worktreePath: cwd,
    sandbox: null,
    taskId,
    capabilities: NO_CAPABILITIES,
    models: [],
    efforts: [],
    modes: [],
    commands: [],
  };
  getChatRepo().save(
    {
      id,
      project_path: repo,
      task_id: taskId,
      cwd,
      worktree_path: cwd,
      agent: 'claude',
      agent_session_id: null,
      sandbox: null,
      role: 'card',
      info: JSON.stringify({ ...info, status: 'exited' }),
      seq: 0,
      created_at: now,
      updated_at: now,
    },
    nodes.map((node, position) => ({ nodeId: node.id, position, body: JSON.stringify(node) })),
    [],
  );
}

const said = (id: string, kind: 'user_message' | 'assistant_message', text: string): ChatNode =>
  kind === 'user_message'
    ? { id, kind, parentId: null, createdAt: 0, text, attachments: [], delivery: 'prompt' }
    : { id, kind, parentId: null, createdAt: 0, text };

async function ouijit(...args: string[]): Promise<unknown> {
  const chunks: string[] = [];
  const spy = vi.spyOn(process.stdout, 'write').mockImplementation((data) => {
    chunks.push(String(data));
    return true;
  });
  const program = new Command();
  program.exitOverride();
  registerChatCommands(program, async () => repo);
  try {
    await program.parseAsync(args, { from: 'user' });
  } finally {
    spy.mockRestore();
  }
  return JSON.parse(chunks.join(''));
}

beforeAll(async () => {
  dataDir.path = fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-chat-open-data-'));
  _resetCacheForTesting();
  fs.mkdirSync(path.dirname(getCliReferencePath()), { recursive: true });
  fs.writeFileSync(getCliReferencePath(), CLI_REFERENCE);
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-agents-'));
  writeFakeExecutable(path.join(bin, 'claude'), `#!/bin/sh\necho "${loadCassette(CASSETTE).version}"\n`);
  process.env.PATH = `${bin}:${originalPath}`;
  process.env.CLAUDE_CONFIG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-claude-'));
  chatHost._setOptionsForTesting({ spawnProcess: replayingSpawn(loadCassettes(CASSETTE)) });

  repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-chat-open-')));
  execSync('git init -q && git -c user.email=t@t -c user.name=t commit -q --allow-empty -m init', { cwd: repo });
  await createTask(repo, 1, 'Not yet begun', { status: 'todo' });
  await createTask(repo, 2, 'Fix auth', { status: 'in_progress', branch: 'T-2', worktreePath: path.join(repo, 'wt') });

  await setGlobalSetting(HOME_CHAT_SETTING_KEYS.agent, 'claude');
  await setGlobalSetting(HOME_CHAT_SETTING_KEYS.sandbox, 'none');
  installHomeChat();
  initCliPanels();
  await startHookServer();
  chat = (await startHomeChat()).info.id;
  for (let i = 0; i < 300 && chatHost.snapshot(chat)?.info.status !== 'idle'; i++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  vi.stubEnv('OUIJIT_API_URL', `http://127.0.0.1:${getApiPort()}`);
  vi.stubEnv('OUIJIT_SESSION_ID', chat);
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await chatHost.stopAll();
  await stopHookServer();
  process.env.PATH = originalPath;
  delete process.env.CLAUDE_CONFIG_DIR;
});

describe('ouijit chat open', () => {
  test('opens a new chat on a started task with its first message, Chat follows it, and only the host may', async () => {
    vi.stubEnv('OUIJIT_CREDENTIAL_FILE', tokenFile(issueToken(chat, 'host')));

    // Only a task already under way has a worktree to open it in.
    await expect(ouijit('chat', 'open', '--task', '1')).rejects.toThrow(
      /Task 1 is not started; start it with ouijit task start/,
    );
    await expect(ouijit('chat', 'open', '--task', '9')).rejects.toThrow(/Task 9 not found/);
    await expect(ouijit('chat', 'open', '--task', '2', '--agent', 'gpt')).rejects.toThrow(/Invalid agent: gpt/);
    expect(opened).toEqual([]);

    const stdin = vi
      .spyOn(process, 'stdin', 'get')
      .mockReturnValue(Readable.from(['add tests for the timeout\n']) as never);
    const result = await ouijit(
      'chat',
      'open',
      '--task',
      '2',
      '--prompt',
      '-',
      '--agent',
      'codex',
      '--sandbox',
      'host',
    );
    stdin.mockRestore();
    expect(result).toMatchObject({ sessionId: opened[0].chat!.id, taskNumber: 2 });
    expect(opened).toEqual([
      expect.objectContaining({
        action: 'open',
        projectPath: repo,
        taskNumber: 2,
        sandbox: 'none',
        chat: { id: expect.any(String), agent: 'codex', prompt: 'add tests for the timeout' },
      }),
    ]);
    // Chat hears what happens on the task its new chat works on.
    expect(await ouijit('chat', 'following')).toEqual([expect.objectContaining({ task: 2, name: 'Fix auth' })]);

    // From a sandbox at View it is the host's, as opening a terminal is.
    await setGlobalSetting(sandboxCliAccessSettingKey(homeChatDir()), 'read');
    vi.stubEnv('OUIJIT_CREDENTIAL_FILE', tokenFile(issueToken(chat, 'sandbox')));
    await expect(ouijit('chat', 'open', '--task', '2')).rejects.toThrow(/Forbidden/);
    expect(opened).toHaveLength(1);
  });

  test('opens a chat on the project with its first message, which Chat follows and reads as any chat', async () => {
    vi.stubEnv('OUIJIT_CREDENTIAL_FILE', tokenFile(issueToken(chat, 'host')));
    await expect(ouijit('chat', 'open', '--from', 'pty-earlier')).rejects.toThrow(/needs --task/);

    const result = await ouijit('chat', 'open', '--prompt', 'plan the billing work', '--agent', 'codex');
    projectChat = opened.at(-1)!.chat!.id!;
    expect(result).toMatchObject({ sessionId: projectChat, taskNumber: null });
    expect(opened.at(-1)).toEqual(
      expect.objectContaining({
        action: 'open',
        projectPath: repo,
        chat: { id: projectChat, agent: 'codex', prompt: 'plan the billing work' },
      }),
    );
    expect(opened.at(-1)!.taskNumber).toBeUndefined();
    // Its first message is Chat's, which is what keeps the turn it starts quiet.
    expect(chatHost.openerOf(projectChat, repo, null)).toBe(chat);
    expect(await ouijit('chat', 'following')).toContainEqual(expect.objectContaining({ chat: projectChat }));
    expect(await ouijit('chat', 'read', projectChat)).toMatchObject({ info: { role: 'card', taskId: null } });

    // From a sandbox below Whole board it is the host's, as a task's chat is.
    await setGlobalSetting(sandboxCliAccessSettingKey(homeChatDir()), 'read');
    vi.stubEnv('OUIJIT_CREDENTIAL_FILE', tokenFile(issueToken(chat, 'sandbox')));
    const before = opened.length;
    await expect(ouijit('chat', 'open', '--prompt', 'again')).rejects.toThrow(/Forbidden/);
    expect(opened).toHaveLength(before);
    await chatHost.stop(projectChat);
  });

  test('opens a chat that carries on another chat of the task, trimmed to its most recent part, as an ended one says to', async () => {
    vi.stubEnv('OUIJIT_CREDENTIAL_FILE', tokenFile(issueToken(chat, 'host')));
    await createTask(repo, 3, 'Other work', {
      status: 'in_progress',
      branch: 'T-3',
      worktreePath: path.join(repo, 'wt3'),
    });
    storedChat('pty-earlier', 2, [
      said('u1', 'user_message', 'the login times out after a minute'),
      said('a1', 'assistant_message', 'The session timeout is hardcoded in auth.ts; I will make it configurable.'),
      {
        id: 't1',
        kind: 'tool_call',
        parentId: null,
        createdAt: 0,
        tool: 'execute',
        name: 'Bash',
        title: 'npm test',
        input: {},
        command: 'npm test',
        output: 'FAIL auth.test.ts\n'.repeat(50),
        exitCode: 1,
        files: [],
        status: 'failed',
      },
    ]);
    storedChat('pty-other-task', 3, [said('o1', 'user_message', 'something else')]);
    const long = Array.from({ length: 12 }, (_, i) =>
      said(`l${i}`, 'assistant_message', `step ${i} ${'x'.repeat(CONTINUATION_BUDGET_CHARS / 10)}`),
    );
    storedChat('pty-long', 2, long);

    const firstMessage = async (...args: string[]) => {
      await ouijit('chat', 'open', '--task', '2', ...args);
      return opened.at(-1)!.chat!.prompt!;
    };

    const seeded = await firstMessage('--from', 'pty-earlier', '--prompt', 'now add a test for it', '--agent', 'pi');
    expect(seeded).toContain('task 2, "Fix auth", in this same worktree');
    expect(seeded).toContain(
      '> the login times out after a minute\n\nThe session timeout is hardcoded in auth.ts; I will make it configurable.\n\n[failed] npm test',
    );
    // A tool step is a line, not its output.
    expect(seeded).not.toContain('FAIL auth.test.ts');
    expect(seeded).not.toContain('were left out');
    expect(seeded.endsWith('now add a test for it')).toBe(true);
    expect(opened.at(-1)!.chat!.agent).toBe('pi');

    const trimmed = await firstMessage('--from', 'pty-long');
    expect(trimmed).toContain('Earlier parts of the conversation were left out');
    expect(trimmed).toContain('step 11 ');
    expect(trimmed).not.toContain('step 0 ');
    expect(trimmed.length).toBeLessThan(CONTINUATION_BUDGET_CHARS + 1_000);

    const before = opened.length;
    await expect(ouijit('chat', 'open', '--task', '2', '--from', 'pty-other-task')).rejects.toThrow(
      /Chat pty-other-task is not on task 2/,
    );
    await expect(ouijit('chat', 'open', '--task', '2', '--from', 'pty-missing')).rejects.toThrow(
      /Chat pty-missing not found/,
    );
    expect(opened).toHaveLength(before);

    // A chat whose agent has gone picks up where it left off when messaged, as the same chat in its own card.
    await ouijit('chat', 'send', 'pty-earlier', 'and the docs');
    expect(opened.at(-1)).toMatchObject({ action: 'open', taskNumber: 2, chat: { id: 'pty-earlier' } });
    expect(
      chatHost
        .snapshot('pty-earlier')!
        .nodes.slice(0, 4)
        .map((node) => ('text' in node ? node.text : node.kind)),
    ).toEqual([
      'the login times out after a minute',
      'The session timeout is hardcoded in auth.ts; I will make it configurable.',
      'tool_call',
      'and the docs',
    ]);
    await chatHost.stop('pty-earlier');
    // Nothing it was running is left to stop.
    await expect(ouijit('chat', 'interrupt', projectChat)).rejects.toThrow(
      'This chat has ended, and what it asked or was running with it. Message it again and it picks up where it left off.',
    );
  });

  test('refuses a model its agent lacks, naming those it has, before the chat is sent anything', async () => {
    vi.stubEnv('OUIJIT_CREDENTIAL_FILE', tokenFile(issueToken(chat, 'host')));
    await expect(ouijit('chat', 'open', '--model', 'gpt-0', '--prompt', 'plan it')).rejects.toThrow(
      /^No model called gpt-0 for Claude Code\. Choose one of: .*\bsonnet\b/,
    );
    const refused = opened.at(-1)!.chat!;
    expect(refused).toMatchObject({ model: 'gpt-0', prompt: 'plan it' });
    expect(chatHost.snapshot(refused.id!)!.nodes.filter((node) => node.kind === 'user_message')).toEqual([]);
  });

  test('on a task whose chat has nothing sent to it yet, sends it the prompt rather than opening a second, until that chat is under way or another agent is asked for', async () => {
    vi.stubEnv('OUIJIT_CREDENTIAL_FILE', tokenFile(issueToken(chat, 'host')));
    await createTask(repo, 4, 'Watchers', {
      status: 'in_progress',
      branch: 'T-4',
      worktreePath: path.join(repo, 'wt4'),
    });
    const empty = 'pty-started-empty';
    await chatHost.start({ id: empty, agent: 'claude', projectPath: repo, cwd: repo, taskId: 4, eager: true });
    const asked = (id: string) =>
      chatHost.snapshot(id)!.nodes.flatMap((node) => (node.kind === 'user_message' ? [node.text] : []));

    const before = opened.length;
    expect(await ouijit('chat', 'open', '--task', '4')).toMatchObject({ sessionId: empty });
    expect(await ouijit('chat', 'open', '--task', '4', '--prompt', 'mock the watchers')).toMatchObject({
      sessionId: empty,
    });
    expect(opened).toHaveLength(before);
    expect(asked(empty)).toEqual(['mock the watchers']);
    expect(await ouijit('chat', 'following')).toContainEqual(expect.objectContaining({ task: 4 }));

    // Under way, it is a chat of its own, and a new one is what was asked for.
    await ouijit('chat', 'open', '--task', '4', '--prompt', 'a second look');
    expect(opened).toHaveLength(before + 1);
    expect(opened.at(-1)).toMatchObject({ taskNumber: 4, chat: { prompt: 'a second look' } });

    const other = 'pty-other-empty';
    await chatHost.start({ id: other, agent: 'claude', projectPath: repo, cwd: repo, taskId: 4, eager: true });
    await ouijit('chat', 'open', '--task', '4', '--agent', 'codex', '--prompt', 'with codex');
    expect(opened).toHaveLength(before + 2);
    expect(asked(other)).toEqual([]);
    await chatHost.stop(empty);
    await chatHost.stop(other);
  });
});
