import { expect, test } from 'vitest';
import { addProject, startOuid } from '../harness/ouid';
import { fakeAcpAgent } from '../harness/fakeAcp';

test("a stopped chat's card comes back while its task is open, across a restart, and is dropped for good once the task is done or gone", async () => {
  let ouid = await startOuid();
  const project = await addProject(ouid);
  await fakeAcpAgent(ouid);
  for (const name of ['Still going', 'Finished']) {
    await ouid.run(['task', 'create', name, '--project', project]);
  }
  const setStatus = async (task: number, status: string) =>
    expect(await ouid.call('task:set-status', project, task, status)).toMatchObject({ success: true });
  await setStatus(1, 'in_progress');
  await setStatus(2, 'in_progress');

  const chats: Record<string, number | null> = {
    'pty-open-task': 1,
    'pty-done-task': 2,
    'pty-no-such-task': 9,
    'pty-project': null,
    'pty-running': 2,
  };
  for (const [id, taskId] of Object.entries(chats)) {
    await ouid.call('chat:start', { id, agent: 'acp', projectPath: project, cwd: project, taskId, eager: true });
    ouid.send('card:set-state', id, { chat: true });
  }
  for (const id of Object.keys(chats)) if (id !== 'pty-running') await ouid.call('chat:stop', id);
  await setStatus(2, 'done');

  const cards = async () =>
    (await ouid.call<Array<{ info: { id: string }; live: boolean }>>('chat:list-cards'))
      .map(({ info }) => info.id)
      .sort();
  expect(await cards()).toEqual(['pty-open-task', 'pty-project', 'pty-running']);
  expect(Object.keys(await ouid.call<Record<string, unknown>>('card:states')).sort()).toEqual([
    'pty-open-task',
    'pty-project',
    'pty-running',
  ]);

  await setStatus(2, 'in_progress');
  expect(await cards()).not.toContain('pty-done-task');

  await ouid.stop();
  ouid = await startOuid(ouid.world);
  expect(await cards()).toEqual(['pty-open-task', 'pty-project', 'pty-running']);
});
