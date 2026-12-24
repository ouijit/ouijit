import * as path from 'node:path';
import { describe, expect, test } from 'vitest';
import { fakeAcpAgent } from '../harness/fakeAcp';
import { addProject, createWorld, ouidBin, sleep, startOuid, until, type Ouid, type World } from '../harness/ouid';
import { openWindow } from '../harness/window';

/** The server an update installs over `OUID_BIN`; the same one unless given, so either side can be another build. */
const nextBin = process.env.OUID_BIN_NEXT ? path.resolve(process.env.OUID_BIN_NEXT) : ouidBin;

interface ChatNode {
  kind: string;
  text?: string;
}

const snapshot = (ouid: Ouid, id: string) =>
  ouid.call<{ info: { status: string }; nodes: ChatNode[] } | null>('chat:snapshot', id);

const texts = async (ouid: Ouid, id: string, kind: string) =>
  ((await snapshot(ouid, id))?.nodes ?? []).filter((node) => node.kind === kind).map((node) => node.text);

const liveChats = async (ouid: Ouid) =>
  (await ouid.call<Array<{ id: string }>>('chat:list-live')).map((chat) => chat.id).sort();

const terminals = async (ouid: Ouid) =>
  (await ouid.call<Array<{ ptyId: string }>>('pty:get-active-sessions')).map((session) => session.ptyId).sort();

async function startChat(ouid: Ouid, project: string, id: string): Promise<void> {
  await ouid.call('chat:start', { id, agent: 'acp', projectPath: project, cwd: project, taskId: null });
}

async function idle(ouid: Ouid, id: string): Promise<void> {
  await until(`${id} is idle`, async () => (await snapshot(ouid, id))?.info.status === 'idle');
}

describe('swapping one ouid for the next', () => {
  test('tasks, projects, terminals, card layouts and chats carry over a stop, a restart and an update, on the same API port', async () => {
    const world = createWorld();
    let ouid = await startOuid(world);
    const project = await addProject(ouid);
    await ouid.run(['task', 'create', 'Kept', '--project', project]);
    const agent = await fakeAcpAgent(ouid);
    await startChat(ouid, project, 'pty-chat');
    await ouid.call('chat:prompt', 'pty-chat', { text: 'remember me #done' }, 'auto');
    await until('the chat replied', async () => (await texts(ouid, 'pty-chat', 'assistant_message')).length > 0);

    const { ptyId } = await ouid.call<{ ptyId: string }>('pty:spawn', {
      cwd: project,
      projectPath: project,
      cols: 80,
      rows: 24,
    });
    let window = openWindow(ouid);
    ouid.send('pty:write', ptyId, 'echo before-$((40+2))\r');
    await until('the shell answered', () => window.output(ptyId).includes('before-42'));
    const card = { focusedAt: 7, ui: { panels: [], tags: ['kept'] } };
    ouid.send('card:set-state', ptyId, card);
    await until('the card is kept', async () => (await ouid.call<Record<string, unknown>>('card:states'))[ptyId]);
    const { apiPort } = await ouid.call<{ apiPort: number }>('ouid:status');

    const carriedOver = async (n: number) => {
      expect(await ouid.call<{ apiPort: number }>('ouid:status')).toMatchObject({ apiPort, draining: false });
      expect(await ouid.call('get-projects')).toEqual([expect.objectContaining({ path: project })]);
      const tasks = await ouid.run<Array<{ name: string }>>(['task', 'list', '--project', project]);
      expect(tasks.map((task) => task.name)).toEqual(['Kept']);

      expect(await terminals(ouid)).toEqual([ptyId]);
      const replay = await ouid.call<{ bufferedOutput: string }>('pty:reconnect', ptyId);
      expect(replay.bufferedOutput).toContain('before-42');
      window.close();
      window = openWindow(ouid);
      ouid.send('pty:write', ptyId, `echo after-$((40+${n}))\r`);
      await until('the same shell answers', () => window.output(ptyId).includes(`after-${40 + n}`));
      ouid.send('pty:write', ptyId, `ouijit task list --project ${project} | grep -c Kept | sed s/^/kept-/\r`);
      await until('the terminal still reaches the API', () => window.output(ptyId).includes('kept-1'));
      expect(await ouid.call('card:states')).toEqual({ [ptyId]: card });

      expect(await liveChats(ouid)).toEqual(['pty-chat']);
      expect(await texts(ouid, 'pty-chat', 'user_message')).toEqual(['remember me #done']);
      await until('its agent started again', () => agent.started().filter((s) => s.session === 'pty-chat').length > n);
    };

    expect(await ouid.stop()).toBe(0);
    ouid = await startOuid(world);
    await carriedOver(1);

    await ouid.call('ouid:restart');
    expect(await ouid.exited).toBe(75);
    ouid = await startOuid(world);
    await carriedOver(2);

    await ouid.call('ouid:stop-for-update');
    expect(await ouid.exited).toBe(0);
    ouid = await startOuid(world, { bin: nextBin });
    await carriedOver(3);
  });

  test('chats running when ouid stopped come back on their conversations; a follower hears of a turn cut off, not of one that had ended; a removed project’s do not', async () => {
    const world: World = createWorld();
    let ouid = await startOuid(world);
    const project = await addProject(ouid);
    const removed = await addProject(ouid, 'removed');
    const agent = await fakeAcpAgent(ouid);
    for (const id of ['pty-follower', 'pty-worker', 'pty-done-follower', 'pty-done'])
      await startChat(ouid, project, id);
    await startChat(ouid, removed, 'pty-removed');
    const { ptyId: removedTerminal } = await ouid.call<{ ptyId: string }>('pty:spawn', {
      cwd: removed,
      projectPath: removed,
      cols: 80,
      rows: 24,
    });
    await ouid.run(['chat', 'follow', 'pty-worker'], { session: 'pty-follower' });
    await ouid.run(['chat', 'follow', 'pty-done'], { session: 'pty-done-follower' });
    await ouid.call('chat:prompt', 'pty-done', { text: 'a short one #done' }, 'auto');
    await ouid.call('chat:prompt', 'pty-worker', { text: 'a long one' }, 'auto');
    await agent.waitForPrompt((p) => p.session === 'pty-worker');
    await idle(ouid, 'pty-done');
    expect(await ouid.call('remove-project', removed)).toMatchObject({ success: true });

    expect(await ouid.stop()).toBe(0);
    ouid = await startOuid(world);
    const back = ['pty-done', 'pty-done-follower', 'pty-follower', 'pty-worker'];
    await until('the chats are back', async () => (await liveChats(ouid)).length >= back.length);
    expect(await liveChats(ouid)).toEqual(back);
    expect(await terminals(ouid)).not.toContain(removedTerminal);
    const told = await agent.waitForPrompt((p) => p.session === 'pty-follower' && p.text.includes('cut off mid-turn'));
    expect(told.text).toContain('message it to continue');
    const news = await ouid.call<Array<{ text: string }>>('chat:news-since', 0);
    expect(news.map((n) => n.text)).toEqual([expect.stringContaining('cut off mid-turn')]);
    expect(await texts(ouid, 'pty-worker', 'user_message')).toEqual(['a long one']);
    expect(agent.received('pty-worker')).toHaveLength(1);
    await sleep(500);
    expect(agent.received('pty-done-follower').filter((p) => p.text.includes('cut off mid-turn'))).toEqual([]);

    agent.release('pty-follower');
    await idle(ouid, 'pty-follower');
    await startChat(ouid, project, 'pty-just-opened');
    const doneAgent = agent
      .started()
      .filter((s) => s.session === 'pty-done')
      .at(-1)!;
    process.kill(doneAgent.pid, 'SIGKILL');
    await ouid.stop('SIGKILL');
    ouid = await startOuid(world);
    await until('the chats are back', async () => (await liveChats(ouid)).includes('pty-just-opened'));
    expect(await liveChats(ouid)).toEqual([...back, 'pty-just-opened'].sort());
  });
});
