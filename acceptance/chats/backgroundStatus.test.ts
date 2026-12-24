import { expect, test } from 'vitest';
import { addProject, createWorld, startOuid, until } from '../harness/ouid';
import { recordedClaude } from '../harness/recorded';
import { readChat, readUntil } from './read';

test('a chat whose turn ended with work still running in the background lists as working until that work ends', async () => {
  const ouid = await startOuid(createWorld(), { env: recordedClaude('claude-background') });
  const project = await addProject(ouid);
  const id = 'pty-background-status';
  await ouid.call('chat:start', { id, agent: 'claude', projectPath: project, cwd: project, taskId: null });
  const listed = async () =>
    (
      await ouid.run<Array<{ sessionId: string; agentStatus: string | null; background?: number }>>(['session', 'list'])
    ).find((session) => session.sessionId === id);

  await ouid.run([
    'chat',
    'send',
    id,
    'First use your Bash tool, in the foreground, to run: sleep 8 && echo ready. Then use your Bash tool with run_in_background set to true to run: sleep 600. Do not wait for it. Then reply with only: started',
  ]);
  const read = await readUntil(
    ouid,
    id,
    'the turn ended with a shell left running',
    (now) => now.info.status === 'idle' && !!now.info.background?.some((task) => task.kind === 'shell'),
  );

  // The turn is over, but the shell it left is not.
  expect(await listed()).toMatchObject({ agentStatus: 'thinking', background: 1 });
  const shell = read.info.background!.find((task) => task.kind === 'shell')!;
  expect(shell.description).toBeTruthy();

  await ouid.call('chat:stopBackground', id, shell.id);
  await until(
    'the shell is gone',
    async () => !(await readChat(ouid, id)).info.background?.some((task) => task.id === shell.id),
  );
  // The recording ends there, so the agent may have gone too; either way it is no longer working.
  const done = await listed();
  expect(done?.agentStatus).not.toBe('thinking');
  expect(done?.background).toBeUndefined();
});
