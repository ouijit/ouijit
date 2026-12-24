import { expect, test } from 'vitest';
import { standInsFor } from '../ouid/olderOuid';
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
