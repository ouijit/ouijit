import { describe, expect, test } from 'vitest';
import { addProject, startOuid } from './harness/ouid';
import { useFakeAcpAgent } from './harness/fakeAcp';
import { useWindow } from './harness/window';

describe('a spawned ouid', () => {
  test('greets, serves its API to the CLI, and runs a chat with the fake agent', async () => {
    const ouid = await startOuid();
    expect(ouid.hello.generation).toBe(1);
    expect(ouid.hello.invoke).toEqual(expect.arrayContaining(['chat:start', 'e2e:api', 'e2e:token-for']));

    const project = await addProject(ouid);
    const created = await ouid.run<{ success: boolean; task: { taskNumber: number } }>([
      'task',
      'create',
      'First',
      '--project',
      project,
    ]);
    expect(created.task.taskNumber).toBe(1);
    const tasks = await ouid.run<Array<{ name: string }>>(['task', 'list', '--project', project]);
    expect(tasks.map((task) => task.name)).toEqual(['First']);

    useWindow(ouid);
    const agent = await useFakeAcpAgent(ouid);
    const opened = await ouid.run<{ sessionId: string }>([
      'chat',
      'open',
      '--agent',
      'acp',
      '--project',
      project,
      '--prompt',
      'hello #done',
    ]);
    const prompt = await agent.waitForPrompt((p) => p.text.includes('hello'));
    expect(prompt.session).toBe(opened.sessionId);
  });
});
