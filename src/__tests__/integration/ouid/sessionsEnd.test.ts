import Database from 'better-sqlite3';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterAll, expect, test, vi } from 'vitest';
import { inScope, type EndedScope, type SessionsEnded } from '../../../endedScope';
import { connectOuid } from '../../../ouid/secret';
import type { Connection } from '../../../ouid/wire';
import type { TaskWorktreeResult } from '../../../types';
import { writeFakeExecutable } from '../../fakeExecutable';
import { shutDown, startOuid, tmpDir, type OuidProcess } from './ouidProcess';

const root = tmpDir('ouijit-ouid-sessions-end-');
const userData = path.join(root, 'data');
let ouid: OuidProcess;

// Claude stands in as a process that never answers: what is under test is that its chat ends.
const bin = path.join(root, 'bin');
fs.mkdirSync(bin);
writeFakeExecutable(
  path.join(bin, 'claude'),
  '#!/bin/sh\n[ "$1" = --version ] && echo "2.1.0 (Claude Code)" || exec sleep 60\n',
);
/** How long a move held for a window waits with no window there. */
const ALONE_MS = 1000;
const env = { PATH: `${bin}:${process.env.PATH}`, OUIJIT_HELD_MOVES_MS: String(ALONE_MS) };

afterAll(async () => {
  if (ouid) await shutDown(ouid);
});

const invoke = <T>(channel: string, ...args: unknown[]) => ouid.connection.invoke(channel, args) as Promise<T>;

/** Asked for once per ouid: each answer ends the token before it. */
let access: Promise<{ url: string; token: string }>;

async function start(): Promise<void> {
  ouid = await startOuid(userData, env);
  access = invoke('e2e:api');
}

async function api<T = unknown>(method: string, route: string, body?: unknown): Promise<T> {
  const { url, token } = await access;
  const response = await fetch(`${url}/api/${route}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  const answer = (await response.json()) as { data: T };
  if (!response.ok) throw new Error(`${method} ${route}: ${JSON.stringify(answer)}`);
  return answer.data;
}

/** The cards one window has open, dropped by what ouid says ended, as the window's own listener does. */
class Window {
  readonly cards = new Map<string, EndedScope>();
  constructor(readonly connection: Connection) {
    connection.onPush((channel, args) => {
      if (channel !== 'sessions:ended') return;
      const { scope, kept } = args[0] as SessionsEnded;
      for (const [id, at] of this.cards) if (!kept.includes(id) && inScope(scope, id, at)) this.cards.delete(id);
    });
  }
}
let windows: Window[] = [];

function repository(name: string): string {
  const repo = path.join(root, name);
  fs.mkdirSync(repo);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo });
  git('init', '-q', '-b', 'main');
  git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init');
  return repo;
}

interface Busy {
  repo: string;
  task: number | null;
  worktree: string;
  terminal: string;
  chat: string;
  /** What runs, and the pids of all but the chat. */
  ids: string[];
  pids: number[];
}

/** An agent's terminal with a script beside it, a chat with a script beside that, and a card whose program already ended. */
async function busy(repo: string, name: string, onTask = true): Promise<Busy> {
  let task: number | null = null;
  let worktree = repo;
  if (onTask) {
    const started = await invoke<TaskWorktreeResult>('task:create-and-start', repo, name);
    task = started.task!.taskNumber;
    worktree = started.worktreePath!;
    fs.writeFileSync(path.join(worktree, 'unsaved.txt'), name);
  }
  const [terminal, chat, script, chatScript, over] = ['terminal', 'chat', 'script', 'chat-script', 'over'].map(
    (kind) => `pty-${name}-${kind}`,
  );
  const at = { projectPath: repo, cwd: worktree, ...(onTask && { worktreePath: worktree }) };
  const pids: number[] = [];
  const spawn = async (options: Record<string, unknown> & { ptyId: string }) => {
    const pidFile = path.join(root, `${options.ptyId}.pid`);
    const command = `sh -c 'echo $$ > ${pidFile}; exec sleep 600'`;
    expect(await invoke('pty:spawn', { ...at, ...options, command })).toMatchObject({ success: true });
    await vi.waitFor(() => expect(fs.readFileSync(pidFile, 'utf8')).toMatch(/\d+\n/), { timeout: 20_000 });
    pids.push(Number(fs.readFileSync(pidFile, 'utf8')));
  };
  await invoke('chat:start', { ...at, id: chat, agent: 'claude', taskId: task, eager: true });
  await Promise.all([
    spawn({ ptyId: terminal, ...(task && { taskId: task }) }),
    spawn({ ptyId: script, isRunner: true, parentPtyId: terminal }),
    spawn({ ptyId: chatScript, isRunner: true, parentPtyId: chat }),
  ]);
  for (const window of windows) {
    for (const id of [terminal, chat, over]) {
      window.cards.set(id, { projectPath: repo, ...(task && { taskNumber: task }) });
    }
  }
  return { repo, task, worktree, terminal, chat, ids: [terminal, chat, script, chatScript], pids };
}

async function running(): Promise<string[]> {
  const ptys = await invoke<{ ptyId: string }[]>('pty:get-active-sessions');
  const chats = await invoke<{ id: string }[]>('chat:list-live');
  return [...ptys.map((s) => s.ptyId), ...chats.map((c) => c.id)];
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** The one thing every way has to come to: nothing it ran runs, and no window has a card, so no row, for it. */
async function expectNothingLeft(name: string, { ids, pids }: Busy): Promise<void> {
  await vi.waitFor(
    async () => {
      const left = await running();
      expect({
        way: name,
        running: ids.filter((id) => left.includes(id)),
        processes: pids.filter(alive),
        cards: windows.map(({ cards }) => [...cards.keys()].filter((id) => id.startsWith(`pty-${name}-`))),
      }).toEqual({ way: name, running: [], processes: [], cards: windows.map(() => []) });
    },
    { timeout: 20_000, interval: 100 },
  );
}

function sql(statement: string, ...values: unknown[]): void {
  const db = new Database(path.join(userData, 'ouijit.db'));
  db.prepare(statement).run(...values);
  db.close();
}

const DAY = 24 * 60 * 60 * 1000;
/** Trashed by a version that left its sessions running. */
const trashedBefore = ({ repo, task }: Busy, daysAgo = 0) =>
  sql(
    'UPDATE tasks SET trashed_at = ? WHERE project_path = ? AND task_number = ?',
    new Date(Date.now() - daysAgo * DAY).toISOString(),
    repo,
    task,
  );

/** Moved to Done with its sessions left for the hook to start beside. */
const doneBefore = ({ repo, task }: Busy) =>
  sql("UPDATE tasks SET status = 'done' WHERE project_path = ? AND task_number = ?", repo, task);

const taskRoute = ({ repo, task }: Busy, rest = '', query = '') =>
  `tasks/${task}${rest}?project=${encodeURIComponent(repo)}${query}`;

/** Every way a task, or a session, goes away, under the channel or route it goes by. */
const WAYS: Record<string, (work: Busy) => Promise<unknown> | void> = {
  'task:trash': ({ repo, task }) => invoke('task:trash', repo, task),
  'DELETE tasks/:number': (work) => api('DELETE', taskRoute(work)),
  'DELETE tasks/:number, permanent': (work) => api('DELETE', taskRoute(work, '', '&permanent=1')),
  // Its terminal's shell went first, leaving the script that ran beside it.
  'DELETE tasks/:number, terminal gone': async (work) => {
    ouid.connection.send('pty:kill', [work.terminal]);
    await api('DELETE', taskRoute(work));
  },
  'trash:purge-task': (work) => {
    trashedBefore(work);
    return invoke('trash:purge-task', work.repo, work.task);
  },
  'task:set-status': ({ repo, task }) => invoke('task:set-status', repo, task, 'done'),
  'task:reorder': ({ repo, task }) => invoke('task:reorder', repo, task, 'done', 0),
  'PATCH tasks/:number/status': (work) => api('PATCH', taskRoute(work, '/status'), { status: 'done' }),
  'sessions:end-task': (work) => {
    doneBefore(work);
    return invoke('sessions:end-task', work.repo, work.task, []);
  },
};

/** Every way a project goes away. */
const PROJECT_WAYS: Record<string, (work: Busy) => Promise<unknown>> = {
  'remove-project': ({ repo }) => invoke('remove-project', repo),
};

/** One terminal or chat, with the script beside it. */
const SESSION_WAYS: Record<string, (id: string) => Promise<unknown> | void> = {
  'sessions:end': (id) => invoke('sessions:end', id),
  'pty:kill': (id) => ouid.connection.send('pty:kill', [id]),
  'DELETE terminals/:ptyId': (id) => api('DELETE', `terminals/${id}`),
};

/** Named like a way for work to go away, and none. */
const NOT_A_WAY = [
  /^(hooks|scripts|lens|automations|machines|github|ouid|chat:empty-for-task|projects:prepare|trash:list|task:trash-risk|reorder-projects)\b/,
  // One of Chat's own conversations, on no task or project, or one already stopped and in the trash.
  /^(homeChat:delete|trash:purge-chat)$/,
  // Its agent starts again in the card it has.
  /^chat:stop$/,
  // Every session on a machine, whose cards stay to say so.
  /^sessions:stop-(all|local)$/,
];
/** Covered below, each with what is its own to check. */
const APART = ['trash:empty', 'projects:apply-folder-change', 'chat:trash'];

test('whatever takes a task, a project or a session away, nothing it ran is left running and no window has a card for it', async () => {
  const repo = repository('project');
  await start();
  // Projects are kept in `root`, so forgetting them all later takes this one.
  await invoke('projects:apply-folder-change', root, 'keep');
  await invoke('add-project', repo);
  windows = [new Window(ouid.connection), new Window(await connectOuid(userData))];

  const known = [...Object.keys(WAYS), ...Object.keys(PROJECT_WAYS), ...Object.keys(SESSION_WAYS), ...APART];
  const routes = fs.readFileSync(path.resolve(__dirname, '../../../api/router.ts'), 'utf8');
  const offered = [
    ...ouid.connection.hello.invoke.filter((channel) =>
      /^(?!.*:(draft|note)).*\b(trash|remove|delete|end|stop|purge|empty|apply-folder)\b/.test(channel),
    ),
    ...[...routes.matchAll(/'(DELETE)',\s*'((?:tasks|terminals|projects)(?:\/:\w+)?)'/g)].map((m) => `${m[1]} ${m[2]}`),
  ];
  expect(offered).toContain('DELETE terminals/:ptyId');
  expect(offered.filter((way) => !known.includes(way) && !NOT_A_WAY.some((not) => not.test(way)))).toEqual([]);

  // Tasks one after another: making them at once races for a number.
  const names = Object.keys(WAYS);
  const work: Busy[] = [];
  for (const [index] of names.entries()) work.push(await busy(repo, `way${index}`));
  const kept = await busy(repo, 'kept');
  const restored = work[names.indexOf('DELETE tasks/:number')];
  await Promise.all(names.map(async (name, index) => WAYS[name](work[index])));
  await Promise.all(names.map((_, index) => expectNothingLeft(`way${index}`, work[index])));

  // Its unsaved work comes back with it.
  await api('POST', taskRoute(restored, '/restore'));
  expect(fs.readFileSync(path.join(restored.worktree, 'unsaved.txt'), 'utf8')).toMatch(/^way\d$/);

  for (const [name, close] of Object.entries(SESSION_WAYS)) {
    const one = await busy(repo, `one${Object.keys(SESSION_WAYS).indexOf(name)}`, false);
    await close(one.terminal);
    await vi.waitFor(async () => expect(await running()).not.toContain(one.terminal));
    expect((await running()).filter((id) => one.ids.includes(id)).sort()).toEqual(
      [one.chat, `${one.chat}-script`].sort(),
    );
    for (const { cards } of windows) expect([cards.has(one.terminal), cards.has(one.chat)]).toEqual([false, true]);
    if (name === 'pty:kill') await invoke('chat:trash', one.chat);
    else await close(one.chat);
    await vi.waitFor(async () => expect((await running()).filter((id) => one.ids.includes(id))).toEqual([]));
    await vi.waitFor(() => expect(one.pids.filter(alive)).toEqual([]), { timeout: 20_000 });
    for (const { cards } of windows) expect(cards.has(one.chat)).toBe(false);
  }

  // A done hook is started beside the work it follows, by a window, which then has the rest end.
  const hooked = await busy(repo, 'hooked');
  await invoke('hooks:save', repo, { type: 'done', name: 'Done', command: 'true' });
  const unhooked = await busy(repo, 'unhooked');
  windows[0].connection.onPush((channel, args) => {
    const move = args[0] as { taskNumber: number; requestId: number };
    if (channel === 'cli:task-completed' && move.taskNumber === hooked.task) {
      void invoke('cli-task-completed:taken', move.requestId);
    }
  });
  await api('PATCH', taskRoute(hooked, '/status'), { status: 'done' });
  // No window takes this one, as when the app runs with its window closed.
  await api('PATCH', taskRoute(unhooked, '/status'), { status: 'done' });
  await expectNothingLeft('unhooked', unhooked);
  expect(await running()).toEqual(expect.arrayContaining(hooked.ids));
  const [hook] = hooked.ids;
  await invoke('sessions:end-task', repo, hooked.task, [hook]);
  expect((await running()).filter((id) => hooked.ids.includes(id)).sort()).toEqual([hook, 'pty-hooked-script'].sort());
  expect(windows[1].cards.has(hook)).toBe(true);
  await api('PATCH', taskRoute(kept, '/status'), { status: 'in_review' });
  await invoke('task:trash', repo, hooked.task);
  await expectNothingLeft('hooked', hooked);

  // The hook waits on the user in a window, which goes before they answer: closed or loading again, then with
  // ouid, which on its way back finds no window either. A task moved on from Done meanwhile keeps what it runs.
  const held = async (name: string) => {
    const work = await busy(repo, name);
    const took = new Promise<void>((resolve) => {
      const stop = ouid.connection.onPush((channel, args) => {
        const move = args[0] as { taskNumber: number; requestId: number };
        if (channel !== 'cli:task-completed' || move.taskNumber !== work.task) return;
        stop();
        void invoke('cli-task-completed:taken', move.requestId).then(() => resolve());
      });
    });
    await api('PATCH', taskRoute(work, '/status'), { status: 'done' });
    await took;
    return work;
  };
  const reloaded = await held('reloaded');
  const movedOn = await held('movedOn');
  await api('PATCH', taskRoute(movedOn, '/status'), { status: 'in_progress' });
  await new Promise((resolve) => setTimeout(resolve, ALONE_MS * 2));
  expect(await running()).toEqual(expect.arrayContaining([...reloaded.ids, ...movedOn.ids]));
  ouid.connection.send('sessions:window-gone', []);
  await expectNothingLeft('reloaded', reloaded);
  expect(await running()).toEqual(expect.arrayContaining(movedOn.ids));

  const quit = await held('quit');
  windows[1].connection.close();
  await ouid.stop();
  windows = [];
  await start();
  await new Promise((resolve) => setTimeout(resolve, ALONE_MS * 2));
  expect(await running()).toContain(quit.terminal);
  ouid.connection.close();
  await vi.waitFor(() => expect(quit.pids.filter(alive)).toEqual([]), { timeout: 20_000 });
  ouid.connection = await connectOuid(userData);
  await expectNothingLeft('quit', quit);
  expect(await running()).toContain(movedOn.terminal);
  windows = [new Window(ouid.connection), new Window(await connectOuid(userData))];

  for (const [index, [, remove]] of Object.entries(PROJECT_WAYS).entries()) {
    const gone = repository(`project${index}`);
    await invoke('add-project', gone);
    const removed = await busy(gone, `project${index}`);
    await remove(removed);
    await expectNothingLeft(`project${index}`, removed);
  }

  // What went while ouid was away, by a version that left it running, or past its days in the trash.
  const orphan = await busy(repo, 'orphan');
  const expired = await busy(repo, 'expired');
  windows[1].connection.close();
  await ouid.stop();
  trashedBefore(orphan);
  trashedBefore(expired, 31);
  await start();
  windows = [];
  await expectNothingLeft('orphan', orphan);
  await expectNothingLeft('expired', expired);
  await vi.waitFor(async () =>
    expect(
      (await invoke<{ tasks: { taskNumber: number }[] }>('trash:list')).tasks.map((t) => t.taskNumber),
    ).not.toContain(expired.task),
  );

  expect(await running()).toEqual(expect.arrayContaining(kept.ids));
  expect(kept.pids.map(alive)).toEqual([true, true, true]);

  windows = [new Window(ouid.connection)];
  const emptied = await busy(repo, 'emptied');
  trashedBefore(emptied);
  await invoke('trash:empty');
  await expectNothingLeft('emptied', emptied);

  await invoke('projects:apply-folder-change', path.join(root, 'elsewhere'), 'forget');
  await expectNothingLeft('kept', kept);
}, 170_000);
