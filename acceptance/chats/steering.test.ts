import { expect, test } from 'vitest';
import { addProject, createWorld, startOuid } from '../harness/ouid';
import { recordedClaude } from '../harness/recorded';
import { readChat, readUntil } from './read';

test('a message sent to an agent that steers is unread until its step ends, and one that interrupts stops the turn and goes next', async () => {
  const ouid = await startOuid(createWorld(), { env: recordedClaude('claude-redirected') });
  const project = await addProject(ouid);
  const id = 'pty-redirected';
  await ouid.call('chat:start', { id, agent: 'claude', projectPath: project, cwd: project, taskId: null });
  await ouid.run(['chat', 'send', id, 'Run the shell command `sleep 30` and then tell me it finished.']);
  await readUntil(ouid, id, 'the command runs', (read) => read.text.includes('[running]'));

  const steer = 'Also mention the word banana.';
  await ouid.run(['chat', 'send', id, steer]);
  expect((await readChat(ouid, id)).unread.map(({ text, delivery }) => ({ text, delivery }))).toEqual([
    { text: steer, delivery: 'steer' },
  ]);

  const redirect = 'Stop that. Reply with only: redirected';
  await ouid.run(['chat', 'send', id, redirect, '--interrupt']);
  const done = await readUntil(
    ouid,
    id,
    'the next turn ends',
    (read) => read.info.status === 'idle' && /redirected/i.test(read.text.split(redirect).at(-1) ?? ''),
  );
  expect(done.text.indexOf('! Stopped')).toBeLessThan(done.text.indexOf(redirect));
  expect(done.unread.map(({ text }) => text)).not.toContain(redirect);
});
