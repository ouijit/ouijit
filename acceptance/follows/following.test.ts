import { describe, expect, test } from 'vitest';
import { addProject, sleep, startOuid, until } from '../harness/ouid';
import { fakeAcpAgent } from '../harness/fakeAcp';
import { openWindow } from '../harness/window';
import { chatsOf, textOf } from './chats';

interface Snapshot {
  info: { status: string; quiet?: boolean };
  nodes: Array<{ kind: string; wake?: boolean; text?: string; notes?: unknown[] }>;
}

const PROJECT_CHAT = 'pty-project-chat';
const WORKER = 'pty-worker';
const TASK_CHAT = 'pty-task-chat';
const TERMINAL = 'pty-terminal';

describe('following', () => {
  test('whoever last set a chat or task work hears what happens to it, until it is done, taken over, or the follower goes', async () => {
    const ouid = await startOuid();
    const project = await addProject(ouid, 'app');
    openWindow(ouid);
    const agent = await fakeAcpAgent(ouid);
    const chats = chatsOf(ouid, agent, project);
    const snapshot = (id: string) => ouid.call<Snapshot>('chat:snapshot', id);
    const asTerminal = (args: string[]) => ouid.cli(args, { session: TERMINAL });
    const follows = async () =>
      (
        await ouid.call<{ parts: Array<{ host: string; follows: Array<{ subject: string; chat: string }> }> }>(
          'orchestration:watch',
          'acceptance-following',
          true,
        )
      ).parts.find((part) => part.host === 'local')!.follows;

    await chats.start(PROJECT_CHAT, { label: 'App' });
    await chats.start(WORKER, { label: 'Flake hunt' });

    expect((await chats.as(PROJECT_CHAT, ['chat', 'send', WORKER, 'Begin.'])).code).toBe(0);
    expect((await chats.following(PROJECT_CHAT)).map((f) => 'chat' in f && f.chat)).toEqual([WORKER]);
    agent.release(WORKER);
    expect(await chats.told(PROJECT_CHAT, WORKER)).toBe(`Ouijit: Flake hunt, chat ${WORKER}, finished its turn.`);
    const news = (await snapshot(PROJECT_CHAT)).nodes.find((node) => node.wake)!;
    expect(news.notes).toEqual([
      { kind: 'event', text: 'Flake hunt finished its turn', who: 'Flake hunt', subject: WORKER },
    ]);
    // The worker's turn reports to the project chat, so it ends without a sound; the news it is told does not.
    expect((await snapshot(WORKER)).info.quiet).toBe(true);
    expect((await snapshot(PROJECT_CHAT)).info.quiet).toBe(false);

    expect((await asTerminal(['chat', 'send', WORKER, 'Again.'])).code).toBe(0);
    expect(await chats.told(PROJECT_CHAT, 'a terminal')).toBe(
      `Ouijit: a terminal set Flake hunt (chat ${WORKER}) work and follows it now. You won't hear from it again unless you message it.`,
    );
    agent.release(WORKER);
    await chats.idle(WORKER);
    expect((await snapshot(WORKER)).info.quiet).toBe(false);
    await sleep(300);
    expect(chats.news(PROJECT_CHAT)).toHaveLength(2);
    expect(await chats.following(PROJECT_CHAT)).toEqual([]);
    const refused = await asTerminal(['chat', 'following']);
    expect(refused.code).not.toBe(0);
    expect(refused.stderr).toContain('Only a chat follows');
    expect((await chats.as(WORKER, ['chat', 'follow', WORKER])).code).toBe(0);
    expect(await chats.following(WORKER)).toEqual([]);
    expect((await chats.as(PROJECT_CHAT, ['chat', 'follow', 'no-such-thing'])).stderr).toContain(
      'No chat or automation no-such-thing',
    );

    await ouid.run(['task', 'create', 'Fix auth', '--project', project]);
    expect((await chats.as(PROJECT_CHAT, ['chat', 'follow', '1'])).code).toBe(0);
    expect(await chats.following(PROJECT_CHAT)).toEqual([{ task: 1, project, name: 'Fix auth', status: 'todo' }]);
    const state = await ouid.call<{ following: Record<string, unknown> }>('homeChat:list');
    expect(state.following[PROJECT_CHAT]).toEqual([{ projectPath: project, taskNumber: 1 }]);
    const move = (status: string) =>
      asTerminal(['task', 'set-status', '1', status, '--skip-hook', '--project', project]);
    expect((await move('in_review')).code).toBe(0);
    expect(await chats.told(PROJECT_CHAT, 'moved')).toBe(
      'Ouijit: Fix auth (T-1 in app) moved from To do to In review.',
    );

    await ouid.call('chat:stop', PROJECT_CHAT);
    const wanted = ouid.waitForPush<[string]>('chat:wanted', ([id]) => id === PROJECT_CHAT);
    expect((await move('in_progress')).code).toBe(0);
    await wanted;
    await chats.start(PROJECT_CHAT, { label: 'App' });
    expect(await chats.told(PROJECT_CHAT, 'In progress')).toBe(
      'Ouijit: Fix auth (T-1 in app) moved from In review to In progress.',
    );

    await chats.start(TASK_CHAT, { taskId: 1, label: 'Fix auth' });
    await ouid.call('chat:prompt', TASK_CHAT, { text: 'Count to 400.' }, 'auto');
    await agent.waitForPrompt((p) => p.session === TASK_CHAT && textOf(p).includes('Count to 400.'));
    expect((await chats.as(PROJECT_CHAT, ['chat', 'send', TASK_CHAT, 'Also check the docs.'])).code).toBe(0);
    const done = await move('done');
    expect(done.json).toMatchObject({ success: true, endedChats: [TASK_CHAT] });
    // The window closes the chats a done task ends.
    await ouid.call('chat:stop', TASK_CHAT);
    expect(await chats.told(PROJECT_CHAT, 'Done')).toBe(
      'Ouijit: Fix auth (T-1 in app) moved from In progress to Done.',
    );
    expect(await chats.told(PROJECT_CHAT, 'ended before reading')).toContain(
      `Fix auth (T-1 in app), chat ${TASK_CHAT}, ended before reading your message "Also check the docs.". Nothing is working on it. Its task is done.`,
    );
    const late = await chats.as(PROJECT_CHAT, ['chat', 'send', TASK_CHAT, 'Hello?']);
    expect(late.code).not.toBe(0);
    expect(await chats.following(PROJECT_CHAT)).toEqual([]);

    const created = await chats.as<{ id: string }>(PROJECT_CHAT, [
      'automation',
      'create',
      'PR sentinel',
      '--endpoint',
      '--agent',
      'acp',
      '--sandbox',
      'host',
      '--instructions',
      'Watch the pull requests.',
    ]);
    expect(created.code).toBe(0);
    const sentinel = created.json.id;
    expect(await chats.following(PROJECT_CHAT)).toEqual([
      { automation: sentinel, name: 'PR sentinel', status: 'active' },
    ]);
    expect((await chats.as(PROJECT_CHAT, ['chat', 'unfollow', sentinel])).code).toBe(0);
    expect(await chats.following(PROJECT_CHAT)).toEqual([]);
    expect((await chats.as(PROJECT_CHAT, ['chat', 'follow', sentinel])).code).toBe(0);
    expect(await chats.following(PROJECT_CHAT)).toHaveLength(1);

    expect((await chats.as(PROJECT_CHAT, ['chat', 'follow', WORKER])).code).toBe(0);
    expect(await follows()).toEqual(expect.arrayContaining([{ subject: WORKER, chat: PROJECT_CHAT }]));
    await ouid.call('chat:trash', PROJECT_CHAT);
    await until('the Overview drops its follows', async () => (await follows()).length === 0);
    await ouid.call('chat:restore', PROJECT_CHAT);
    expect((await ouid.call<{ following: Record<string, unknown> }>('homeChat:list')).following).toEqual({});
    await ouid.call('orchestration:unwatch', 'acceptance-following');
  });
});
