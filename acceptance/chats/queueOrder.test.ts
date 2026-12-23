import { describe, expect, test } from 'vitest';
import { addProject, startOuid, until } from '../harness/ouid';
import { fakeAcpAgent, type FakeAcpAgent } from '../harness/fakeAcp';
import { openWindow } from '../harness/window';
import { readChat, said } from './read';

const messages = (agent: FakeAcpAgent) => agent.received().flatMap((prompt) => prompt.text.match(/msg-\d+/g) ?? []);

async function givenNext(agent: FakeAcpAgent, next: string): Promise<void> {
  await until(
    `the agent was given ${next}; it has ${messages(agent).join(' ')}`,
    () => messages(agent).at(-1) === next,
  );
}

async function endTurn(agent: FakeAcpAgent, next?: string): Promise<void> {
  agent.release();
  if (next) await givenNext(agent, next);
}

describe('messages sent while a chat works', () => {
  test('reach the agent, and read in the transcript, in the order they were sent: queued, interrupting, and across a restart', async () => {
    let ouid = await startOuid();
    const project = await addProject(ouid);
    openWindow(ouid);
    const agent = await fakeAcpAgent(ouid);
    const { sessionId: chat } = await ouid.run<{ sessionId: string }>([
      'chat',
      'open',
      '--agent',
      'acp',
      '--project',
      project,
      '--prompt',
      'msg-1',
    ]);
    await givenNext(agent, 'msg-1');
    const send = (text: string, ...flags: string[]) => ouid.run(['chat', 'send', chat, text, ...flags]);

    for (const text of ['msg-2', 'msg-3', 'msg-4']) await send(text);
    let read = await readChat(ouid, chat);
    expect(read.info.status).toBe('running');
    expect(said(read.text)).toEqual(['msg-1', 'msg-2', 'msg-3', 'msg-4']);
    expect(read.unread.map((message) => [message.text, message.delivery])).toEqual([
      ['msg-2', 'queued'],
      ['msg-3', 'queued'],
      ['msg-4', 'queued'],
    ]);

    await endTurn(agent, 'msg-2');
    read = await readChat(ouid, chat);
    expect(said(read.text)).toEqual(['msg-1', 'reply 1', 'msg-2', 'msg-3', 'msg-4']);
    expect(read.unread.map((message) => message.text)).toEqual(['msg-3', 'msg-4']);
    await endTurn(agent, 'msg-3');
    await endTurn(agent, 'msg-4');
    expect(said((await readChat(ouid, chat)).text)).toEqual([
      'msg-1',
      'reply 1',
      'msg-2',
      'reply 2',
      'msg-3',
      'reply 3',
      'msg-4',
    ]);

    await send('msg-5');
    await send('msg-6', '--interrupt');
    await givenNext(agent, 'msg-5');
    await send('msg-7', '--interrupt');
    await givenNext(agent, 'msg-6');
    await endTurn(agent, 'msg-7');
    expect(messages(agent)).toEqual(['msg-1', 'msg-2', 'msg-3', 'msg-4', 'msg-5', 'msg-6', 'msg-7']);
    expect(said((await readChat(ouid, chat)).text).filter((line) => line.startsWith('msg-'))).toEqual(messages(agent));

    await send('msg-8');
    await send('msg-9');
    await ouid.stop();
    ouid = await startOuid(ouid.world);
    await givenNext(agent, 'msg-8');
    expect(agent.started()).toHaveLength(2);
    await endTurn(agent, 'msg-9');
    expect(messages(agent).slice(-3)).toEqual(['msg-7', 'msg-8', 'msg-9']);
    read = await readChat(ouid, chat);
    expect(said(read.text).filter((line) => line.startsWith('msg-'))).toEqual(messages(agent));
    expect(read.unread).toEqual([]);

    // Asked to restart, ouid waits for the turn to end, then exits for its supervisor to start it again.
    await ouid.call('ouid:restart');
    expect((await ouid.call<{ draining: boolean }>('ouid:status')).draining).toBe(true);
    agent.release();
    expect(await ouid.exited).toBe(75);
    ouid = await startOuid(ouid.world);
    await until('the chat is back and idle', async () => (await readChat(ouid, chat)).info.status === 'idle');
    await ouid.run(['chat', 'send', chat, 'msg-10']);
    await givenNext(agent, 'msg-10');
    expect(agent.started()).toHaveLength(3);

    await ouid.run(['chat', 'interrupt', chat]);
    await until('the turn ended', async () => (await readChat(ouid, chat)).info.status === 'idle');
    expect(messages(agent).slice(-2)).toEqual(['msg-9', 'msg-10']);
  });
});
