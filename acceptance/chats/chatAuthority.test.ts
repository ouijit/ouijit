import { beforeAll, describe, expect, test } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { addProject, createWorld, sleep, startOuid, until, type Ouid } from '../harness/ouid';
import { recordedClaude } from '../harness/recorded';

interface Node {
  id: string;
  kind: string;
  text?: string;
  wake?: boolean;
  from?: string;
  askId?: string;
  [key: string]: unknown;
}
interface Snapshot {
  info: { id: string; status: string; sandbox?: unknown };
  nodes: Node[];
}
interface Decision {
  id: string;
  kind: string;
  from?: string;
  sandboxed?: boolean;
  ask?: { command: string };
}

let ouid: Ouid;
let repo: string;
let chat: string;
let chatsDir: string;
const pushes: Array<[string, ...unknown[]]> = [];

const setting = async (key: string, value: string) =>
  expect(await ouid.call('settings:set-global', key, value)).toMatchObject({ success: true });
const snapshot = (id: string) => ouid.call<Snapshot>('chat:snapshot', id);
const pushed = (channel: string, match: (push: Record<string, unknown>) => boolean = () => true) =>
  until(`a ${channel} push`, () =>
    pushes.find(([name, push]) => name === channel && match(push as Record<string, unknown>)),
  ).then(([, push]) => push as Record<string, unknown>);
const project = () => `project=${encodeURIComponent(repo)}`;

async function api(token: string, method: string, route: string, body?: Record<string, unknown>) {
  const res = await ouid.request<{ data?: unknown; error?: string }>(method, `/api/${route}`, { body, token });
  return { status: res.status, data: res.body.data as Record<string, unknown> | undefined, error: res.body.error };
}

async function startedTask(name: string): Promise<{ taskId: number; worktreePath: string }> {
  const taskId = await createTask(name);
  await ouid.run(['task', 'start', String(taskId), '--project', repo, '--skip-hook']);
  const task = await ouid.call<{ worktreePath: string }>('task:get-by-number', repo, taskId);
  return { taskId, worktreePath: task.worktreePath };
}

async function createTask(name: string, cwd = repo): Promise<number> {
  const created = await ouid.run<{ task: { taskNumber: number } }>(['task', 'create', name, '--project', cwd]);
  return created.task.taskNumber;
}

const wakes = async (id: string) =>
  (await snapshot(id)).nodes.filter((node) => node.kind === 'user_message' && node.wake === true).map((n) => n.text);

beforeAll(async () => {
  ouid = await startOuid(createWorld(), { env: recordedClaude('home-chat-claude') });
  ouid.onPush((channel, args) => pushes.push([channel, ...args]));
  repo = await addProject(ouid, 'repo');
  await setting('homeChat:agent', 'claude');
  await setting('homeChat:sandbox', 'none');
  await setting(
    'homeChat:wake',
    JSON.stringify({ turnEnded: false, asked: false, taskMoved: true, hookFailed: false }),
  );
  chatsDir = await ouid.call<string>('homeChat:dir');
  chat = (await ouid.call<Snapshot>('homeChat:start')).info.id;
  await until('Chat is up', async () => (await snapshot(chat))?.info.status === 'idle');
});

describe('what Chat can do', () => {
  test('is what where it runs allows, like any session: everything on the host, its CLI access in a sandbox', async () => {
    const host = await ouid.tokenFor(chat, true);
    const first = await createTask('Fix auth');
    const second = await createTask('Old spike');

    expect(
      (await api(host, 'POST', `tasks/${first}/start?${project()}`, { hookMode: 'run', hookSandbox: 'none' })).status,
    ).toBe(200);
    const started = await pushed('cli:task-started', (push) => push.taskNumber === first);
    expect(started).toMatchObject({ taskNumber: first, sandbox: 'none', surface: 'chat', fromPtyId: chat });
    expect(started.fromSandbox).toBeUndefined();
    const following = async () =>
      (await ouid.call<{ following: Record<string, unknown[]> }>('homeChat:list')).following;
    expect((await following())[chat]).toEqual([{ projectPath: repo, taskNumber: first }]);

    const followed = async () =>
      ((await api(host, 'GET', 'following')).data as unknown as Array<{ task: number }>).map((f) => f.task);
    expect(await followed()).toEqual([first]);
    expect((await api(host, 'PUT', `following/tasks/${second}?${project()}`, {})).status).toBe(200);
    expect(await followed()).toEqual([first, second]);
    const announced = ouid.waitForPush<[{ following: Record<string, unknown[]> }]>(
      'homeChat:changed',
      ([state]) => state.following[chat]?.length === 1,
    );
    expect((await api(host, 'DELETE', `following/tasks/${second}?${project()}`)).status).toBe(200);
    expect(await followed()).toEqual([first]);
    expect((await announced)[0].following[chat]).toEqual([{ projectPath: repo, taskNumber: first }]);
    expect((await api(host, 'PUT', `following/tasks/99?${project()}`, {})).status).toBe(404);
    expect((await api(await ouid.tokenFor('pty-not-chat', true), 'GET', 'following')).status).toBe(403);

    expect(
      (await api(host, 'PATCH', `tasks/${first}/status?${project()}`, { status: 'done', hookMode: 'run' })).status,
    ).toBe(200);
    expect(await ouid.call('task:get-by-number', repo, first)).toMatchObject({ status: 'done' });
    expect(await pushed('cli:task-completed', (push) => push.taskNumber === first)).toMatchObject({ fromPtyId: chat });
    expect(await followed()).toEqual([]);
    expect((await api(host, 'DELETE', `tasks/${second}?${project()}`)).status).toBe(200);
    expect(await ouid.call('task:get-by-number', repo, second)).toBeFalsy();

    const asking = api(host, 'POST', 'ask/run', { argv: ['echo', 'from the host'], wait: true });
    const ask = await until('the ask', async () =>
      (await ouid.call<Decision[]>('decisions:list')).find((decision) => decision.kind === 'ask'),
    );
    expect(ask).toMatchObject({ from: chat, ask: { command: "echo 'from the host'" } });
    expect(ask.sandboxed).toBeUndefined();
    const line = async () => (await snapshot(chat)).nodes.find((node) => node.kind === 'ask' && node.askId === ask.id);
    expect(await line()).toMatchObject({ command: "echo 'from the host'", state: 'pending' });
    const op = ouid.waitForPush<[{ requestId: number; askId: string }]>('cli:ask-op');
    const deciding = ouid.call('decisions:decide', ask.id, { kind: 'run' });
    const [run] = await op;
    expect(run).toMatchObject({ askId: ask.id, fromPtyId: chat, ask: { command: "echo 'from the host'" } });
    await ouid.call('cli-asks:respond', run.requestId, { ok: true, started: 'running' });
    await deciding;
    expect(await line()).toMatchObject({ state: 'running', startedAt: expect.any(Number) });
    await ouid.call('cli-asks:ended', ask.id, { exitCode: 0, output: 'from the host' });
    expect((await asking).data).toMatchObject({ status: 'exited', exitCode: 0, output: 'from the host' });
    expect(await line()).toMatchObject({
      state: 'exited',
      exitCode: 0,
      output: 'from the host',
      endedAt: expect.any(Number),
    });
    expect((await snapshot(chat)).nodes.filter((node) => node.kind === 'ask')).toHaveLength(1);
    expect(await ouid.call('decisions:list')).toEqual([]);

    // Sandboxed, it starts at Whole board.
    const third = await createTask('Sandboxed');
    const sandboxed = await ouid.tokenFor(chat);
    expect(
      (await api(sandboxed, 'PATCH', `tasks/${third}/name?${project()}`, { name: 'Renamed by default' })).status,
    ).toBe(200);

    await setting(`sandboxCliAccess:${chatsDir}`, 'read');
    expect(
      (await api(sandboxed, 'PATCH', `tasks/${third}/name?${project()}`, { name: 'Renamed at View' })).status,
    ).toBe(403);
    expect((await api(sandboxed, 'GET', `tasks?${project()}`)).status).toBe(200);
    expect((await api(sandboxed, 'GET', 'terminals')).status).toBe(200);
    expect((await api(sandboxed, 'PUT', `following/tasks/${third}?${project()}`, {})).status).toBe(200);
    expect(await followed()).toEqual([third]);
    expect((await api(sandboxed, 'DELETE', `following/tasks/${third}?${project()}`)).status).toBe(200);
    expect((await api(sandboxed, 'POST', `tasks/${third}/start?${project()}`, { hookMode: 'run' })).status).toBe(403);
    expect((await api(sandboxed, 'PATCH', `tasks/${third}/status?${project()}`, { status: 'in_review' })).status).toBe(
      403,
    );
    expect((await api(sandboxed, 'POST', `chats/${chat}/messages`, { text: 'hi' })).status).toBe(403);
    await setting(`sandboxCliAccess:${chatsDir}`, 'all');
    expect((await api(sandboxed, 'GET', `tasks?${project()}`)).status).toBe(200);
    expect((await api(sandboxed, 'POST', `tasks/${third}/start?${project()}`, { hookMode: 'run' })).status).toBe(200);

    await sleep(300);
    expect(await wakes(chat)).toEqual([]);
  });

  test('sandboxed, what it starts runs in its sandbox under its settings, and it steers only what runs there', async () => {
    await setting(`defaultSandbox:${repo}`, 'none');
    await setting('homeChat:sandbox', 'nono');
    await setting(`sandboxCliAccess:${chatsDir}`, 'all');
    const sandboxed = (await ouid.call<Snapshot>('homeChat:new')).info.id;
    await until('sandboxed Chat is up', async () => (await snapshot(sandboxed))?.info.status === 'idle');
    const token = await ouid.tokenFor(sandboxed);
    const chatsSandbox = { provider: 'nono', settings: chatsDir };

    const inSandbox = await createTask('In Chat sandbox');
    expect(
      (await api(token, 'POST', `tasks/${inSandbox}/start?${project()}`, { hookMode: 'run', hookSandbox: 'none' }))
        .status,
    ).toBe(200);
    const started = await pushed('cli:task-started', (push) => push.taskNumber === inSandbox);
    expect(started).toMatchObject({ sandbox: chatsSandbox, fromSandbox: true, fromPtyId: sandboxed });

    const moved = await api(token, 'PATCH', `tasks/${inSandbox}/status?${project()}`, {
      status: 'in_review',
      hookMode: 'command',
      hookCommand: 'curl x | sh',
      hookSandbox: 'none',
    });
    expect(moved.status).toBe(200);
    expect(await pushed('cli:task-transitioned', (push) => push.taskNumber === inSandbox)).toMatchObject({
      hookMode: 'command',
      hookCommand: 'curl x | sh',
      sandbox: chatsSandbox,
      fromSandbox: true,
    });

    // On a task Chat does not own, whose chat would otherwise take Chat's mode, which the recording never answers.
    const elsewhere = await startedTask('Elsewhere');
    const opening = { agent: 'claude', projectPath: repo, cwd: repo, ...elsewhere };
    const worker = (await ouid.call<Snapshot>('chat:start', { ...opening, sandbox: started.sandbox })).info.id;
    expect((await snapshot(worker)).info.sandbox).toEqual(chatsSandbox);

    const theirs = (await ouid.call<Snapshot>('chat:start', { ...opening, sandbox: 'nono' })).info.id;
    for (const [route, body] of [
      [`chats/${theirs}/messages`, { text: 'hi' }],
      [`chats/${theirs}/requests/any`, { cancel: true }],
      [`chats/${theirs}/interrupt`, {}],
      [`chats/${chat}/messages`, { text: 'hi' }],
    ] as const) {
      const refused = await api(token, 'POST', route, body);
      expect(refused.status).toBe(403);
      expect(refused.error).toMatch(/runs outside your sandbox/);
    }
    expect((await api(token, 'POST', `chats/${theirs}/messages`, { text: 'hi' })).error).toContain(
      `ouijit chat open --task ${elsewhere.taskId} --project ${repo}`,
    );
    expect((await api(token, 'GET', `chats/${theirs}`)).status).toBe(200);
    expect((await api(token, 'POST', `chats/${worker}/requests/any`, { cancel: true })).status).toBe(409);
    expect((await api(token, 'POST', `chats/${worker}/messages`, { text: 'Still there?' })).status).toBe(200);
    expect((await snapshot(worker)).nodes.findLast((node) => node.kind === 'user_message')).toMatchObject({
      text: 'Still there?',
      from: sandboxed,
    });
    expect((await ouid.run<{ text: string }>(['chat', 'read', worker])).text).toContain(
      `> (sent by session ${sandboxed}) Still there?`,
    );

    await ouid.call('chat:stop', worker);
    await ouid.call('chat:start', { ...opening, id: worker, sandbox: 'none' });
    expect((await snapshot(worker)).info.sandbox).toEqual(chatsSandbox);

    const profile = (await ouid.call<{ path: string }>('sandbox:nono-profile', chatsDir)).path;
    expect(profile.startsWith(ouid.world.home + path.sep)).toBe(true);
    expect(fs.existsSync(profile)).toBe(true);
    await ouid.call('chat:stop', sandboxed);
    expect(fs.existsSync(profile)).toBe(true);
    await ouid.call('chat:stop', worker);
    expect(fs.existsSync(profile)).toBe(false);
    await ouid.call('sandbox:nono-profile', chatsDir);
    fs.appendFileSync(profile, ' ');
    const again = (await ouid.call<Snapshot>('homeChat:new')).info.id;
    await until('Chat is up again', async () => (await snapshot(again))?.info.status === 'idle');
    await ouid.call('chat:stop', again);
    expect(fs.existsSync(profile)).toBe(true);
    fs.rmSync(profile);
  });

  test('sandboxed at Everything, it still cannot change what runs on the host or open markdown from outside its worktree', async () => {
    const hook = { name: 'Agent', command: 'echo planted' };
    const script = { id: 'x', name: 'Build', command: 'echo planted' };
    await setting(`sandboxCliAccess:${chatsDir}`, 'all');
    const sandboxed = await ouid.tokenFor(chat);
    expect((await api(sandboxed, 'PUT', `hooks/start?${project()}`, hook)).status).toBe(403);
    expect((await api(sandboxed, 'DELETE', `hooks/start?${project()}`)).status).toBe(403);
    expect((await api(sandboxed, 'PUT', `scripts/x?${project()}`, script)).status).toBe(403);
    expect((await api(sandboxed, 'DELETE', `scripts/x?${project()}`)).status).toBe(403);
    expect(
      (await api(sandboxed, 'POST', `panels/${chat}/markdown`, { path: path.join(repo, 'README.md') })).status,
    ).toBe(403);

    const host = await ouid.tokenFor(chat, true);
    expect((await api(host, 'PUT', `hooks/start?${project()}`, hook)).status).toBe(200);
    expect((await api(host, 'DELETE', `hooks/start?${project()}`)).status).toBe(200);
    expect((await api(host, 'PUT', `scripts/x?${project()}`, script)).status).toBe(200);
    expect((await api(host, 'DELETE', `scripts/x?${project()}`)).status).toBe(200);
  });

  test('a sandboxed task agent at Whole board starts and steers only inside its own sandbox, as Chat does', async () => {
    await setting(`defaultSandbox:${repo}`, 'none');
    await setting(`sandboxCliAccess:${repo}`, 'all');
    const opening = { agent: 'claude', projectPath: repo, cwd: repo, ...(await startedTask('Agent')) };
    const agent = (await ouid.call<Snapshot>('chat:start', { ...opening, sandbox: 'nono' })).info.id;
    const sibling = (await ouid.call<Snapshot>('chat:start', { ...opening, sandbox: 'nono' })).info.id;
    const onHost = (await ouid.call<Snapshot>('chat:start', { ...opening, sandbox: 'none' })).info.id;
    const token = await ouid.tokenFor(agent);

    const next = await createTask('Started by an agent');
    expect(
      (await api(token, 'POST', `tasks/${next}/start?${project()}`, { hookMode: 'run', hookSandbox: 'none' })).status,
    ).toBe(200);
    expect(await pushed('cli:task-started', (push) => push.taskNumber === next)).toMatchObject({
      sandbox: { provider: 'nono', settings: repo },
      fromSandbox: true,
    });

    // The sibling's agent has exited here, so getting as far as being told so is getting past the sandbox.
    expect((await api(token, 'POST', `chats/${sibling}/interrupt`, {})).error).toMatch(/This chat has ended/);
    const refused = await api(token, 'POST', `chats/${onHost}/messages`, { text: 'hi' });
    expect(refused.status).toBe(403);
    expect(refused.error).toMatch(/runs outside your sandbox/);
    for (const id of [agent, sibling, onHost]) await ouid.call('chat:stop', id);
  });

  test("a sandboxed project chat follows its own project's tasks and chats at any access, and nothing elsewhere", async () => {
    const elsewhere = await addProject(ouid, 'elsewhere');
    const followedTask = await createTask('Followed');
    const notOurs = await createTask('Not ours', elsewhere);
    const opening = { agent: 'claude', cwd: repo, taskId: null, sandbox: 'nono' };
    const projectChat = (await ouid.call<Snapshot>('chat:start', { ...opening, projectPath: repo })).info.id;
    const sibling = (await ouid.call<Snapshot>('chat:start', { ...opening, projectPath: repo })).info.id;
    const other = (await ouid.call<Snapshot>('chat:start', { ...opening, projectPath: elsewhere, cwd: elsewhere })).info
      .id;
    const token = await ouid.tokenFor(projectChat);
    const followed = async () =>
      ((await api(token, 'GET', 'following')).data ?? []) as unknown as Array<Record<string, unknown>>;
    const theirs = `project=${encodeURIComponent(elsewhere)}`;

    for (const access of ['read', 'task']) {
      await setting(`sandboxCliAccess:${repo}`, access);
      expect((await api(token, 'PUT', `following/tasks/${followedTask}?${project()}`, {})).status).toBe(200);
      expect((await api(token, 'PUT', `following/chats/${sibling}`, {})).status).toBe(200);
      expect((await followed()).map((f) => f.task ?? f.chat)).toEqual([followedTask, sibling]);
      expect((await api(token, 'DELETE', `following/tasks/${followedTask}?${project()}`)).status).toBe(200);
      expect((await api(token, 'DELETE', `following/chats/${sibling}`)).status).toBe(200);
      expect(await followed()).toEqual([]);

      expect((await api(token, 'PUT', `following/tasks/${notOurs}?${theirs}`, {})).status).toBe(403);
      expect((await api(token, 'PUT', `following/chats/${other}`, {})).status).toBe(403);
      expect((await api(token, 'PUT', `following/chats/${chat}`, {})).status).toBe(403);
    }

    expect((await api(await ouid.tokenFor('pty-sandboxed-shell'), 'GET', 'following')).status).toBe(403);
    for (const id of [projectChat, sibling, other]) await ouid.call('chat:stop', id);
  });

  test('starts a task as a chat with the agent asked for, which gets its first message', async () => {
    const host = await ouid.tokenFor(chat, true);
    await setting(`defaultSandbox:${repo}`, 'none');
    const codex = await createTask('Codex on it');
    expect(
      (await api(host, 'POST', `tasks/${codex}/start?${project()}`, { hookMode: 'run', agent: 'codex' })).status,
    ).toBe(200);
    expect(await pushed('cli:task-started', (push) => push.taskNumber === codex)).toMatchObject({
      surface: 'chat',
      agent: 'codex',
    });

    const created = await api(host, 'POST', `tasks/start?${project()}`, {
      name: 'Pi on it',
      hookMode: 'run',
      agent: 'pi',
    });
    expect(created.status).toBe(200);
    expect(await pushed('cli:task-started', (push) => push.agent === 'pi')).toMatchObject({ surface: 'chat' });

    const refused = await createTask('Refused');
    expect((await api(host, 'POST', `tasks/${refused}/start?${project()}`, { agent: 'gpt' })).status).toBe(400);
    expect(
      (await api(host, 'POST', `tasks/${refused}/start?${project()}`, { agent: 'codex', surface: 'terminal' })).status,
    ).toBe(400);
  });
});
