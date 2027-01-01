import { describe, expect, test } from 'vitest';
import type { ChatSnapshot } from '../../../chat/model';
import type { HomeChatState } from '../../../chat/preferences';
import { remoteHome, local, until, ouijit, chatWithStandin, machine, stopRemote } from './machinesHarness';

describe('another machine', () => {
  test('Chat follows a task on the machine as it does one here, and hears what happens to it there', async () => {
    const { there, cli, chat, told, freshChat } = await chatWithStandin();
    const api = (await local.connection.invoke('e2e:api', [])) as { url: string; credentialFile: string };

    const started = (await chat('task', 'create-and-start', 'Followed there', '--project', there, '--skip-hook')) as {
      task: { taskNumber: number };
    };
    const number = String(started.task.taskNumber);
    const followed = { task: started.task.taskNumber, project: there, name: 'Followed there', status: 'in_progress' };
    expect(await chat('chat', 'following')).toEqual([followed]);

    await chat('chat', 'unfollow', number, '--project', there);
    expect(await chat('chat', 'following')).toEqual([]);
    await chat('chat', 'follow', number, '--project', there);
    expect(await chat('chat', 'following')).toEqual([followed]);

    // Moved there by someone else, Chat is told; a hook failing there, which that machine reports, too.
    cli(api.credentialFile, 'task', 'set-status', number, 'in_review', '--project', there);
    await told(`Followed there (T-${number} in followed) moved from In progress to In review.`);
    await freshChat();
    await local.connection.invoke('homeChat:wake', [
      'hookFailed',
      'The review hook on Followed there failed',
      'The review hook failed',
      { projectPath: there, taskNumber: started.task.taskNumber },
    ]);
    await told('The review hook on Followed there failed');
    await chat('chat', 'unfollow', number, '--project', there);
  }, 120_000);

  test('Chat follows a chat on the machine, and hears of its approvals, its turns and its being cut off by a restart there', async () => {
    const { connection } = local;
    const { there, chatId, chat, told, freshChat } = await chatWithStandin();
    const worker = (
      (await connection.invoke('chat:start', [
        { agent: 'claude', projectPath: there, cwd: there, taskId: null, mode: 'default', label: 'Worker there' },
      ])) as ChatSnapshot
    ).info.id;
    const status = async () =>
      ((await connection.invoke('chat:snapshot', [worker])) as ChatSnapshot | null)?.info.status;
    await until(status, (s) => s === 'idle', 'the chat there never started');

    await chat('chat', 'follow', worker);
    expect(await chat('chat', 'following')).toEqual([{ chat: worker, label: 'Worker there', status: 'idle' }]);
    const sidebar = async () => ((await connection.invoke('homeChat:list', [])) as HomeChatState).following[chatId];
    expect(await sidebar()).toEqual([{ chat: worker, projectPath: there, label: 'Worker there' }]);
    await chat('chat', 'unfollow', worker);
    expect(await chat('chat', 'following')).toEqual([]);

    // Messaged by Chat, it is followed again; it waits on approval, and a restart there cuts the turn off.
    await freshChat();
    await chat('chat', 'send', worker, 'Create a file named hello.txt containing the single word hi.');
    expect(await sidebar()).toEqual([{ chat: worker, projectPath: there, label: 'Worker there' }]);
    await told(`Worker there, chat ${worker}, is waiting on an approval`);
    await freshChat();
    await stopRemote(remoteHome);
    await until(machine('standin'), (m) => m.status === 'connected', 'never came back');
    await told(`Worker there, chat ${worker}, was cut off mid-turn when Ouijit restarted.`);

    // Taken up again, it asks once more, and once allowed it finishes its turn.
    await until(status, (s) => s === 'idle', 'the chat there never came back');
    await chat('chat', 'send', worker, 'Create a file named hello.txt containing the single word hi.');
    const pending = await until(
      async () => connection.invoke('chat:snapshot', [worker]) as Promise<ChatSnapshot>,
      (snapshot) => snapshot.nodes.some((node) => node.kind === 'request' && node.status === 'pending'),
      'never asked again',
    );
    const request = pending.nodes.find((node) => node.kind === 'request' && node.status === 'pending')!;
    await freshChat();
    await connection.invoke('chat:answer', [worker, request.id, { kind: 'option', optionId: 'allow' }]);
    await told(`Worker there, chat ${worker}, finished its turn.`);
  }, 180_000);

  test("a sandboxed Chat works on the machine's projects at its CLI access, and asks for the rest", async () => {
    const { there, chatId } = await chatWithStandin();
    const { connection } = local;
    // A token's access is read from its chat while it runs.
    await connection.invoke('homeChat:start', []);
    const homeDir = ((await connection.invoke('chat:snapshot', [chatId])) as ChatSnapshot).info.projectPath;
    const atAccess = async (level: string) => {
      await connection.invoke('settings:set-global', [`sandboxCliAccess:${homeDir}`, level]);
      const credentialFile = (await connection.invoke('e2e:credential-for', [chatId])) as string;
      return (...args: string[]) => ouijit(credentialFile, ...args);
    };

    const board = await atAccess('all');
    const started = JSON.parse(
      board('task', 'create-and-start', 'Started from a sandbox', '--project', there, '--skip-hook'),
    ) as { task: { taskNumber: number } };
    const number = String(started.task.taskNumber);
    board('task', 'set-status', number, 'in_review', '--project', there, '--skip-hook');
    expect(JSON.parse(board('project', 'create', 'Sandboxed', '--machine', 'standin'))).toMatchObject({
      success: true,
      projectPath: `ssh://standin${remoteHome}/Ouijit/projects/Sandboxed`,
    });
    expect(() => board('chat', 'open', '--project', there)).toThrow(
      /Forbidden: .*ouijit ask run .* -- ouijit chat open --project/,
    );

    const view = await atAccess('read');
    expect(JSON.parse(view('task', 'get', number, '--project', there))).toMatchObject({ status: 'in_review' });
    expect(() => view('project', 'create', 'Viewed', '--machine', 'standin')).toThrow(/Forbidden/);
    view('chat', 'follow', number, '--project', there);
    expect(JSON.parse(view('chat', 'following'))).toContainEqual(expect.objectContaining({ task: Number(number) }));
    expect(() => view('task', 'set-status', number, 'done', '--project', there)).toThrow(
      /Forbidden: .*ouijit ask run .* -- ouijit task set-status/,
    );
    expect(JSON.parse(view('task', 'get', number, '--project', there))).toMatchObject({ status: 'in_review' });
  }, 120_000);
});
