import { describe, expect, test } from 'vitest';
import { addProject, sleep, startOuid, until, type Ouid } from '../harness/ouid';
import { fakeAcpAgent } from '../harness/fakeAcp';
import { openWindow } from '../harness/window';
import { readChat, said } from './read';
import { useToolAgent } from './toolAgent';

async function openChat(ouid: Ouid, prompt: string): Promise<string> {
  const project = await addProject(ouid);
  const opened = await ouid.run<{ sessionId: string }>([
    'chat',
    'open',
    '--agent',
    'acp',
    '--project',
    project,
    '--prompt',
    prompt,
  ]);
  return opened.sessionId;
}

describe('a chat across ouid restarting', () => {
  test('comes back on its conversation; a turn cut off reads as interrupted, and one a restart waits on ends with an interrupt', async () => {
    let ouid = await startOuid();
    openWindow(ouid);
    const agent = await useToolAgent(ouid);
    const chat = await openChat(ouid, 'Build');
    await until('the tool runs', async () => (await readChat(ouid, chat)).text.includes('[running] Build'));

    await ouid.stop();
    ouid = await startOuid(ouid.world);
    let read = await until('the chat is back', async () => {
      const back = await readChat(ouid, chat);
      return back.info.status === 'idle' && back;
    });
    expect(read.text).toContain('[interrupted] Build');
    expect(agent.starts()).toBe(2);
    expect(agent.received()).toEqual(['Build']);

    await ouid.run(['chat', 'send', chat, 'Test']);
    await until('the next tool runs', async () => (await readChat(ouid, chat)).text.includes('[running] Test'));
    await ouid.call('ouid:restart');
    await sleep(500);
    expect(ouid.child.exitCode).toBeNull();
    expect((await ouid.call<{ draining: boolean }>('ouid:status')).draining).toBe(true);
    await ouid.run(['chat', 'interrupt', chat]);
    expect(await ouid.exited).toBe(75);

    ouid = await startOuid(ouid.world);
    read = await until('the chat is back again', async () => {
      const back = await readChat(ouid, chat);
      return back.info.status === 'idle' && back;
    });
    expect(read.text).not.toContain('[running]');
    expect(read.text.indexOf('[interrupted] Build')).toBeLessThan(read.text.indexOf('> (sent by session'));
    expect(agent.starts()).toBe(3);
    expect(agent.received()).toEqual(['Build', 'Test']);
  });

  // The ACP driver numbers its nodes per agent process, so the next process's first reply takes the id of the chat's first.
  test.fails("what a resumed chat's agent says goes after what it said before", async () => {
    let ouid = await startOuid();
    openWindow(ouid);
    const agent = await fakeAcpAgent(ouid);
    const chat = await openChat(ouid, 'msg-1 #done');
    await until('the first reply', async () => (await readChat(ouid, chat)).text.includes('reply 1'));
    await ouid.stop();
    ouid = await startOuid(ouid.world);
    await ouid.run(['chat', 'send', chat, 'msg-2 #done']);
    await agent.waitForPrompt((prompt) => prompt.text.includes('msg-2'));
    const read = await until('the turn ended', async () => {
      const after = await readChat(ouid, chat);
      return after.info.status === 'idle' && after;
    });
    expect(said(read.text)).toEqual(['msg-1', 'reply 1', 'msg-2', 'reply 1']);
  });

  // The turn ending starts the queued one, and the drain sees the idle moment between them and exits mid-delivery.
  test.fails('a message queued behind the turn a restart waits on reaches the next ouid’s agent', async () => {
    let ouid = await startOuid();
    openWindow(ouid);
    const agent = await fakeAcpAgent(ouid);
    const chat = await openChat(ouid, 'msg-1');
    await agent.waitForPrompt((prompt) => prompt.text.includes('msg-1'));
    await ouid.run(['chat', 'send', chat, 'msg-2']);
    await ouid.call('ouid:restart');
    agent.release();
    expect(await ouid.exited).toBe(75);
    ouid = await startOuid(ouid.world);
    await agent.waitForPrompt((prompt) => prompt.text.includes('msg-2'), 5000);
  });
});
