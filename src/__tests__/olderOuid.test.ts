import { expect, test } from 'vitest';
import { callEndingOlder, standInsFor } from '../ouid/olderOuid';
import type { ChatSessionInfo } from '../chat/model';
import type { Hello } from '../ouid/wire';

const chat = (id: string, role: ChatSessionInfo['role'], projectPath = '') =>
  ({ id, role, projectPath, cwd: '/', worktreePath: null, sandbox: null, taskId: null }) as ChatSessionInfo;

/** An ouid from before `chat:list-cards`, answering only the channels it had, with only what each returns. */
function olderOuid() {
  const live = [chat('pty-orchestrator', 'card'), chat('home-1', 'home')];
  const stored = new Map([['pty-stopped', chat('pty-stopped', 'card', '/work/alpha')]]);
  const cards = {
    'pty-orchestrator': { chat: true, focusedAt: 2 },
    'pty-stopped': { chat: true, focusedAt: 1 },
    'pty-shell': { focusedAt: 3 },
    'pty-forgotten': { chat: true, focusedAt: 0 },
  };
  const channels: Record<string, (id?: unknown) => unknown> = {
    'chat:list-live': () => live,
    'card:states': () => cards,
    'chat:snapshot': (id) => {
      const info = stored.get(id as string);
      return info ? { info, nodes: [] } : null;
    },
  };
  const hello = { invoke: Object.keys(channels) } as Hello;
  const call = async (channel: string, args: unknown[]) => {
    const answer = channels[channel];
    if (!answer) throw new Error(`No handler registered for '${channel}'`);
    return answer(args[0]);
  };
  return { hello, call };
}

test('an ouid from before chat:list-cards still gives back every open card chat, running or stopped', async () => {
  const older = olderOuid();
  const listCards = standInsFor(older.hello, older.call)['chat:list-cards'];
  expect(await listCards()).toEqual([
    { info: chat('pty-orchestrator', 'card'), live: true },
    { info: chat('pty-stopped', 'card', '/work/alpha'), live: false },
  ]);

  const current = { ...older.hello, invoke: [...older.hello.invoke, 'chat:list-cards'] };
  expect(standInsFor(current, older.call)).not.toHaveProperty('chat:list-cards');
});

test('an ouid from before the Overview answers that it has none, so the panel says so rather than showing nothing', async () => {
  const older = olderOuid();
  const standIns = standInsFor(older.hello, older.call);
  expect(await standIns['orchestration:watch']()).toBeNull();
  expect(await standIns['orchestration:renew']()).toBe(false);

  const current = { ...older.hello, invoke: [...older.hello.invoke, 'chat:list-cards', 'orchestration:watch'] };
  expect(standInsFor(current, older.call)).toEqual({});
});

test('an ouid from before sessions:end, which left ending to the window, still has what goes away ended and its cards dropped', async () => {
  const at = { projectPath: 'ssh://box/work/alpha' };
  const ptys = [
    { ptyId: 'pty-shell', ...at, taskId: 3 },
    { ptyId: 'pty-hook', ...at, taskId: 3 },
    { ptyId: 'pty-script', ...at, parentPtyId: 'pty-chat' },
    { ptyId: 'pty-other', ...at, taskId: 4 },
  ];
  const done = new Set<unknown>();
  const heard: unknown[][] = [];
  const older = {
    hello: { invoke: ['task:set-status', 'task:reorder', 'remove-project'] } as Hello,
    call: async (channel: string, args: unknown[]) => {
      if (channel === 'pty:get-active-sessions') return ptys;
      if (channel === 'chat:list-live') return [{ ...chat('pty-chat', 'card', at.projectPath), taskId: 3 }];
      if (channel === 'task:get-by-number') return { status: done.has(args[1]) ? 'done' : 'in_review' };
      if (channel === 'task:set-status' || channel === 'task:reorder') done.add(args[1]);
      else heard.push([channel, ...args]);
      return { success: true };
    },
    send: (channel: string, args: unknown[]) => heard.push([channel, ...args]),
    push: (channel: string, args: unknown[]) => heard.push([channel, ...args]),
  };
  const ended = async (channel: string, ...args: unknown[]) => {
    heard.length = 0;
    await callEndingOlder(older, channel, args);
    return [...heard];
  };
  const task = { projectPath: at.projectPath, taskNumber: 3 };

  expect(await ended('task:reorder', at.projectPath, 3, 'done', 0, ['pty-hook'])).toEqual([
    ['pty:kill', 'pty-shell'],
    ['pty:kill', 'pty-script'],
    ['sessions:ended', { scope: task, kept: ['pty-hook'] }],
    ['chat:stop', 'pty-chat'],
  ]);
  // Moved within Done, what has been opened on it since goes on.
  expect(await ended('task:reorder', at.projectPath, 3, 'done', 1)).toEqual([]);
  expect(await ended('sessions:end', 'pty-other')).toEqual([
    ['pty:kill', 'pty-other'],
    ['sessions:ended', { scope: { sessionId: 'pty-other' }, kept: [] }],
  ]);

  expect(callEndingOlder(older, 'task:set-status', [at.projectPath, 3, 'in_review'])).toBeUndefined();
  const current = { ...older, hello: { invoke: ['sessions:end'] } as Hello };
  expect(callEndingOlder(current, 'task:set-status', [at.projectPath, 3, 'done'])).toBeUndefined();
});
