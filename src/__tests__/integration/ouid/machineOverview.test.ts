import { expect, describe, test } from 'vitest';
import type { ChatSnapshot } from '../../../chat/model';
import { applyPatch } from '../../../orchestration/patch';
import type { OrchestrationMessage, OrchestrationPatch, OrchestrationSnapshot } from '../../../orchestration/types';
import { remoteHome, local, until, chatWithStandin, machine, stopRemote } from './machinesHarness';

describe('another machine', () => {
  test("the Overview shows the machine's own part live: its chats and tasks, Chat's follow across, a message each way, and Not reachable while it is gone", async () => {
    const { connection } = local;
    const { there, chatId, chat, freshChat } = await chatWithStandin();
    let seen: OrchestrationSnapshot = { parts: [] };
    const messages: OrchestrationMessage[] = [];
    connection.onPush((channel, args) => {
      if (channel === 'orchestration:patch') seen = applyPatch(seen, args[0] as OrchestrationPatch) ?? seen;
      if (channel === 'orchestration:message') messages.push(args[0] as OrchestrationMessage);
    });
    const part = (host: string) => seen.parts.find((p) => p.host === host);
    const look = async () => {
      seen = (await connection.invoke('orchestration:watch', ['overview-test'])) as OrchestrationSnapshot;
      return seen;
    };

    const started = (await chat('task', 'create-and-start', 'Seen there', '--project', there, '--skip-hook')) as {
      task: { taskNumber: number };
    };
    const key = `${there}#${started.task.taskNumber}`;
    const worker = (
      (await connection.invoke('chat:start', [
        { agent: 'claude', projectPath: there, cwd: there, taskId: null, mode: 'default', label: 'Overview worker' },
      ])) as ChatSnapshot
    ).info.id;
    await until(
      async () => ((await connection.invoke('chat:snapshot', [worker])) as ChatSnapshot | null)?.info.status,
      (s) => s === 'idle',
      'the chat there never started',
    );

    await until(look, () => !!part('standin')?.chats.some((c) => c.id === worker), 'the machine never joined');
    const held = setInterval(() => void connection.invoke('orchestration:renew', ['overview-test']), 5_000);
    expect(part('standin')).toMatchObject({ name: 'standin', state: 'live' });
    expect(part('standin')!.tasks.map((t) => [t.key, t.name, t.status])).toContainEqual([
      key,
      'Seen there',
      'in_progress',
    ]);
    // Chat's follow is kept here, and joins it to the task there.
    expect(part('local')!.follows).toContainEqual({ subject: key, chat: chatId });

    await freshChat();
    await chat('chat', 'send', worker, 'Say hi.');
    await until(
      async () => messages,
      (all) => all.some((m) => m.from === chatId && m.to === worker),
      'no message went there',
    );

    await stopRemote(remoteHome);
    await until(
      async () => part('standin')?.state,
      (state) => state === 'unreachable',
      'never went unreachable',
    );
    expect(part('standin')!.tasks.map((t) => t.key)).toContain(key);
    await until(machine('standin'), (m) => m.status === 'connected', 'never came back');
    await until(
      async () => part('standin')?.state,
      (state) => state === 'live',
      'never came back live',
    );
    clearInterval(held);
    await connection.invoke('orchestration:unwatch', ['overview-test']);
    await chat('chat', 'unfollow', String(started.task.taskNumber), '--project', there);
  }, 180_000);
});
