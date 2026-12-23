import { beforeAll, describe, expect, test } from 'vitest';
import { addProject, startOuid, type Ouid } from '../harness/ouid';
import { fakeAcpAgent, type FakeAcpAgent } from '../harness/fakeAcp';
import { openWindow, type Op, type TestWindow } from '../harness/window';
import { chatsOf, textOf, type Chats } from './chats';

interface ChatOp extends Op {
  projectPath: string;
  taskNumber?: number;
  sandbox?: string;
  chat: { id: string; agent?: string; prompt?: string; model?: string };
}

interface Read {
  info: { role: string; taskId: number | null; status: string };
  text: string;
  nodes: Array<{ kind: string; text?: string; from?: string }>;
}

let ouid: Ouid;
let agent: FakeAcpAgent;
let window: TestWindow;
let chats: Chats;
let project: string;
let chat: string;
const worktrees = new Map<number, string>();

const opened = () =>
  window.ops.filter(({ kind, op }) => kind === 'terminal' && op.action === 'open').map(({ op }) => op as ChatOp);
const chatOpen = <T = { sessionId: string; taskNumber: number | null }>(args: string[], stdin?: string) =>
  chats.as<T>(chat, ['chat', 'open', '--project', project, ...args], stdin);
const failure = async (args: string[]) => {
  const result = await chatOpen(args);
  expect(result.code).not.toBe(0);
  return result.stderr;
};

async function startTask(name: string, number: number): Promise<void> {
  await ouid.run(['task', 'create', name, '--project', project]);
  if (number < 2) return;
  await ouid.run(['task', 'start', String(number), '--skip-hook', '--project', project]);
  const task = await ouid.call<{ worktreePath: string }>('task:get-by-number', project, number);
  worktrees.set(number, task.worktreePath);
}

beforeAll(async () => {
  ouid = await startOuid();
  project = await addProject(ouid, 'app');
  window = openWindow(ouid);
  // The window opens what it is asked to; an agent the fake does not stand in for is left unstarted.
  window.handle('terminal', (op) => {
    const asked = (op as ChatOp).chat;
    return op.action === 'open' && asked && asked.agent !== 'acp' ? { ok: true, ptyId: asked.id } : undefined;
  });
  agent = await fakeAcpAgent(ouid);
  chats = chatsOf(ouid, agent, project);
  await ouid.call('settings:set-global', 'homeChat:agent', 'acp');
  await ouid.call('settings:set-global', 'homeChat:sandbox', 'none');
  chat = (await ouid.call<{ info: { id: string } }>('homeChat:new')).info.id;
  await chats.idle(chat);
  await startTask('Not yet begun', 1);
  await startTask('Fix auth', 2);
  await startTask('Other work', 3);
  await startTask('Watchers', 4);
});

describe('ouijit chat open', () => {
  test('opens a new chat on a started task with its first message, Chat follows it, and only the host may', async () => {
    expect(await failure(['--task', '1'])).toMatch(/Task 1 is not started; start it with ouijit task start/);
    expect(await failure(['--task', '9'])).toMatch(/Task 9 not found/);
    expect(await failure(['--task', '2', '--agent', 'gpt'])).toMatch(/Invalid agent: gpt/);
    expect(opened()).toEqual([]);

    const result = await chatOpen(
      ['--task', '2', '--prompt', '-', '--agent', 'acp', '--sandbox', 'host'],
      'add tests for the timeout\n',
    );
    expect(result.code).toBe(0);
    const [op] = opened();
    expect(result.json).toMatchObject({ sessionId: op.chat.id, taskNumber: 2 });
    expect(op).toMatchObject({
      action: 'open',
      projectPath: project,
      taskNumber: 2,
      sandbox: 'none',
      chat: { id: op.chat.id, agent: 'acp', prompt: 'add tests for the timeout' },
    });
    await agent.waitForPrompt((p) => p.session === op.chat.id && textOf(p) === 'add tests for the timeout');
    expect(await chats.following(chat)).toEqual([expect.objectContaining({ task: 2, name: 'Fix auth' })]);

    const dir = await ouid.call<string>('homeChat:dir');
    await ouid.call('settings:set-global', `sandboxCliAccess:${dir}`, 'read');
    const sandboxed = await ouid.cli(['chat', 'open', '--project', project, '--task', '2'], {
      session: chat,
      sandboxed: true,
    });
    expect(sandboxed.code).not.toBe(0);
    expect(sandboxed.stderr).toMatch(/Forbidden/);
    expect(opened()).toHaveLength(1);
  });

  test('opens a chat on the project with its first message, which Chat follows and reads as any chat', async () => {
    expect(await failure(['--from', 'pty-earlier'])).toMatch(/needs --task/);

    const result = await chatOpen(['--prompt', 'plan the billing work', '--agent', 'acp']);
    const op = opened().at(-1)!;
    const planner = op.chat.id;
    expect(result.json).toMatchObject({ sessionId: planner, taskNumber: null });
    expect(op).toMatchObject({ action: 'open', projectPath: project, chat: { id: planner, agent: 'acp' } });
    expect(op.taskNumber).toBeUndefined();
    expect(await chats.following(chat)).toContainEqual(expect.objectContaining({ chat: planner }));
    const read = (await chats.as<Read>(chat, ['chat', 'read', planner])).json;
    expect(read.info).toMatchObject({ role: 'card', taskId: null });
    // Its first message is Chat's, which is what keeps the turn it starts quiet.
    expect(read.nodes.find((node) => node.kind === 'user_message')).toMatchObject({
      text: 'plan the billing work',
      from: chat,
    });

    const sandboxed = await ouid.cli(['chat', 'open', '--project', project, '--prompt', 'again'], {
      session: chat,
      sandboxed: true,
    });
    expect(sandboxed.stderr).toMatch(/Forbidden/);
    await ouid.call('chat:stop', planner);
    const stopped = await chats.as(chat, ['chat', 'interrupt', planner]);
    expect(stopped.stderr).toContain(
      'This chat has ended, and what it asked or was running with it. Message it again and it picks up where it left off.',
    );
  });

  test('opens a chat that carries on another chat of the task, trimmed to its most recent part, and an ended one picks up when messaged', async () => {
    const say = async (id: string, text: string) => {
      const before = agent.received(id).length;
      await ouid.call('chat:prompt', id, { text: `${text}\n#done` }, 'auto');
      await agent.waitForPrompt(() => agent.received(id).length > before);
      await chats.idle(id);
    };
    await chats.start('pty-earlier', { taskId: 2, cwd: worktrees.get(2) });
    await say('pty-earlier', 'the login times out after a minute\n$ echo The session timeout is hardcoded in auth.ts.');
    await chats.start('pty-other-task', { taskId: 3, cwd: worktrees.get(3) });
    await say('pty-other-task', 'something else');
    await chats.start('pty-long', { taskId: 2, cwd: worktrees.get(2) });
    for (let i = 0; i < 12; i++)
      await say('pty-long', `step ${i}\n$ printf 'step ${i} '; head -c 4000 /dev/zero | tr '\\0' x`);
    for (const id of ['pty-earlier', 'pty-other-task', 'pty-long']) await ouid.call('chat:stop', id);

    const firstMessage = async (...args: string[]) => {
      const result = await chatOpen(['--task', '2', ...args]);
      expect(result.code).toBe(0);
      return opened().at(-1)!.chat.prompt!;
    };
    const seeded = await firstMessage('--from', 'pty-earlier', '--prompt', 'now add a test for it', '--agent', 'acp');
    expect(seeded).toContain('task 2, "Fix auth", in this same worktree');
    expect(seeded).toMatch(/^> .*the login times out after a minute$/m);
    expect(seeded).toContain('The session timeout is hardcoded in auth.ts.');
    expect(seeded).not.toContain('were left out');
    expect(seeded.endsWith('now add a test for it')).toBe(true);
    await agent.waitForPrompt((p) => p.session === opened().at(-1)!.chat.id && textOf(p) === seeded);

    const trimmed = await firstMessage('--from', 'pty-long', '--agent', 'acp');
    expect(trimmed).toContain('Earlier parts of the conversation were left out');
    expect(trimmed).toContain('step 11 ');
    expect(trimmed).not.toContain('step 0 ');
    expect(trimmed.length).toBeLessThan(41_000);

    const before = opened().length;
    expect(await failure(['--task', '2', '--from', 'pty-other-task'])).toMatch(/Chat pty-other-task is not on task 2/);
    expect(await failure(['--task', '2', '--from', 'pty-missing'])).toMatch(/Chat pty-missing not found/);
    expect(opened()).toHaveLength(before);

    expect((await chats.as(chat, ['chat', 'send', 'pty-earlier', 'and the docs'])).code).toBe(0);
    expect(opened().at(-1)).toMatchObject({ action: 'open', taskNumber: 2, chat: { id: 'pty-earlier' } });
    await agent.waitForPrompt((p) => p.session === 'pty-earlier' && textOf(p).endsWith('and the docs'));
    const read = (await chats.as<Read>(chat, ['chat', 'read', 'pty-earlier'])).json;
    expect(read.nodes.filter((node) => node.kind === 'user_message').map((node) => node.text)).toEqual([
      'the login times out after a minute\n$ echo The session timeout is hardcoded in auth.ts.\n#done',
      'and the docs',
    ]);
  });

  test('on a task whose chat has nothing sent to it yet, sends it the prompt rather than opening a second, until that chat is under way or another agent is asked for', async () => {
    const empty = 'pty-started-empty';
    await chats.start(empty, { taskId: 4, cwd: worktrees.get(4) });

    const before = opened().length;
    expect((await chatOpen(['--task', '4'])).json).toMatchObject({ sessionId: empty });
    expect((await chatOpen(['--task', '4', '--prompt', 'mock the watchers'])).json).toMatchObject({
      sessionId: empty,
    });
    expect(opened()).toHaveLength(before);
    await agent.waitForPrompt((p) => p.session === empty && textOf(p) === 'mock the watchers');
    expect(await chats.following(chat)).toContainEqual(expect.objectContaining({ task: 4 }));

    await chatOpen(['--task', '4', '--prompt', 'a second look', '--agent', 'acp']);
    expect(opened()).toHaveLength(before + 1);
    expect(opened().at(-1)).toMatchObject({ taskNumber: 4, chat: { prompt: 'a second look' } });

    const other = 'pty-other-empty';
    await chats.start(other, { taskId: 4, cwd: worktrees.get(4) });
    await chatOpen(['--task', '4', '--agent', 'codex', '--prompt', 'with codex']);
    expect(opened()).toHaveLength(before + 2);
    expect(opened().at(-1)).toMatchObject({ taskNumber: 4, chat: { agent: 'codex', prompt: 'with codex' } });
    expect(agent.received(other)).toEqual([]);
  });
});
