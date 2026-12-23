import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, test } from 'vitest';
import { addProject, createWorld, startOuid, until, type Ouid } from '../harness/ouid';
import { fakePi, type FakePi } from '../harness/fakePi';
import { openWindow } from '../harness/window';
import { readChat, said, type ChatRead } from './read';

interface Snapshot {
  info: ChatRead['info'] & {
    agentSessionId: string;
    label?: string;
    models?: unknown[];
    efforts?: unknown[];
    commands?: unknown[];
    mcp?: object;
  };
  nodes: Array<{ kind: string; text?: string; status?: string }>;
}

const snapshot = (ouid: Ouid, id: string) => ouid.call<Snapshot>('chat:snapshot', id);

async function start(pi: FakePi, world = createWorld()): Promise<{ ouid: Ouid; project: string }> {
  const ouid = await startOuid(world, { env: pi.env });
  openWindow(ouid);
  return { ouid, project: await addProject(ouid) };
}

async function openPi(ouid: Ouid, project: string, prompt: string, ...flags: string[]): Promise<string> {
  const args = ['chat', 'open', '--agent', 'pi', '--project', project, ...flags, '--prompt', prompt];
  return (await ouid.run<{ sessionId: string }>(args)).sessionId;
}

function streaming(ouid: Ouid, id: string): Promise<Snapshot> {
  return until('the reply streams', async () => {
    const snap = await snapshot(ouid, id);
    const last = snap.nodes.at(-1);
    return last?.kind === 'assistant_message' && last.status === 'running' && last.text === 'reply ' && snap;
  });
}

function idle(ouid: Ouid, id: string): Promise<ChatRead> {
  return until('the turn ended', async () => {
    const read = await readChat(ouid, id);
    return read.info.status === 'idle' && read;
  });
}

const unread = async (ouid: Ouid, id: string) =>
  (await readChat(ouid, id)).unread.map(({ text, delivery }) => `${text} ${delivery}`);

describe('a pi chat', () => {
  test('opened from the CLI streams its reply, runs its tools, takes in what was queued and steered in turn, and is named by pi', async () => {
    const pi = fakePi();
    const { ouid, project } = await start(pi);
    const chat = await openPi(ouid, project, 'msg-1\n$ echo tool-ran');

    const live = await streaming(ouid, chat);
    expect(pi.started()).toHaveLength(1);
    const [argv] = pi.started().map((started) => started.argv);
    expect(argv.slice(0, 4)).toEqual(['--mode', 'rpc', '--session-id', live.info.agentSessionId]);
    expect(argv[4]).toBe('--append-system-prompt');
    expect(argv[5]).toContain('# Ouijit CLI Reference');
    expect(argv).not.toContain('--extension');
    const info = await until('pi says what it offers', async () => {
      const read = (await snapshot(ouid, chat)).info;
      return read.models && read.mcp && read;
    });
    expect(info).toMatchObject({
      agent: 'pi',
      agentVersion: '1.7.0',
      model: 'fake/large',
      effort: 'high',
      models: [
        { id: 'fake/large', label: 'Fake Large', description: 'fake' },
        { id: 'fake/small', label: 'Fake Small', description: 'fake' },
      ],
      efforts: [
        { id: 'off', label: 'off' },
        { id: 'low', label: 'low' },
        { id: 'high', label: 'high' },
      ],
      mcp: { servers: [] },
      usage: { contextTokens: 25, contextWindow: 200000 },
    });
    expect(info.commands).toContainEqual({ name: 'review', description: 'Review the working tree' });
    expect((await readChat(ouid, chat)).text).toContain('[completed] echo tool-ran');

    await until('pi names the chat', async () => (await snapshot(ouid, chat)).info.label === 'Pi Named This');
    const oneShot = JSON.parse(fs.readFileSync(path.join(pi.dir, 'oneShots'), 'utf8')) as { argv: string[] };
    expect(oneShot.argv.slice(0, 3)).toEqual(['-p', '--no-session', '--no-tools']);
    expect(oneShot.argv[3]).toContain('msg-1');

    await ouid.call('chat:prompt', chat, { text: 'msg-2' }, 'queue');
    await ouid.call('chat:prompt', chat, { text: 'msg-3' }, 'queue');
    expect(await unread(ouid, chat)).toEqual(['msg-2 queued', 'msg-3 queued']);
    pi.release();
    await until('msg-2 is taken in', async () => (await unread(ouid, chat)).join() === 'msg-3 queued');
    pi.release();
    await until('msg-3 is taken in', async () => (await unread(ouid, chat)).length === 0);

    await streaming(ouid, chat);
    await ouid.run(['chat', 'send', chat, 'msg-4']);
    expect(await unread(ouid, chat)).toEqual(['msg-4 steer']);
    pi.release();
    await until('msg-4 is taken in', async () => (await unread(ouid, chat)).length === 0);
    pi.release();
    const done = await idle(ouid, chat);
    expect(said(done.text)).toEqual(['msg-1', 'reply 1', 'msg-2', 'reply 2', 'msg-3', 'reply 3', 'msg-4', 'reply 4']);
    expect(done.text).toContain('reply 1\ntool-ran');
    expect(pi.received().map(({ text, streamingBehavior }) => [text.split('\n')[0], streamingBehavior])).toEqual([
      ['msg-1', undefined],
      ['msg-2', 'followUp'],
      ['msg-3', 'followUp'],
      ['msg-4', 'steer'],
    ]);
    expect(pi.started()).toHaveLength(1);
  }, 60_000);

  test('asks before each tool call when approvals are on, and blocks it, runs it or always allows it as answered', async () => {
    const pi = fakePi();
    const { ouid, project } = await start(pi);
    await ouid.call('settings:set-global', 'chat:piApprovals', '1');
    const chat = 'pty-pi-approvals';
    await ouid.call('chat:start', { id: chat, agent: 'pi', projectPath: project, cwd: project, taskId: null });
    const gate = path.join(ouid.world.home, '.config', 'Ouijit', 'pi', 'ouijit-approvals.ts');
    expect(pi.started()[0].argv.slice(-2)).toEqual(['--extension', gate]);
    expect(fs.existsSync(gate)).toBe(true);

    const asked = () =>
      until('pi asks', async () => {
        const read = await readChat(ouid, chat);
        return read.pending.length > 0 && read.pending;
      });
    await ouid.run(['chat', 'send', chat, 'msg-1 #done\n$ echo one']);
    const [first] = await asked();
    expect(first).toMatchObject({
      title: 'bash: echo one',
      options: [
        { id: 'Allow', kind: 'allow_once' },
        { id: 'Always allow bash', kind: 'allow_always' },
        { id: 'Block', kind: 'reject_once' },
      ],
    });
    await ouid.run(['chat', 'answer', chat, first.id, '--option', 'Block']);
    let read = await idle(ouid, chat);
    expect(read.text).toContain('[failed] echo one');
    expect(read.text).toContain('reply 1\nThe user blocked this tool call.');

    await ouid.run(['chat', 'send', chat, 'msg-2 #done\n$ echo two']);
    await ouid.run(['chat', 'answer', chat, (await asked())[0].id, '--option', 'Allow']);
    read = await idle(ouid, chat);
    expect(read.text).toContain('reply 2\ntwo');

    await ouid.run(['chat', 'send', chat, 'msg-3 #done\n$ echo three\n$ echo four']);
    await ouid.run(['chat', 'answer', chat, (await asked())[0].id, '--option', 'Always allow bash']);
    read = await idle(ouid, chat);
    expect(read.text).toContain('reply 3\nthree\nfour');
    expect(read.pending).toEqual([]);
    expect(pi.commands(chat).filter((command) => command.type === 'extension_ui_response')).toHaveLength(3);
  }, 60_000);

  test('opened on a model pi lacks is refused, listing those it has; on one it has, it runs there, and model, effort and interrupt reach pi', async () => {
    const pi = fakePi();
    const { ouid, project } = await start(pi);
    const refused = await ouid.cli(['chat', 'open', '--agent', 'pi', '--project', project, '--model', 'fake/nope']);
    expect(refused.code).not.toBe(0);
    expect(refused.stderr).toContain('No model called fake/nope for Pi. Choose one of: fake/large, fake/small');

    const chat = await openPi(ouid, project, 'msg-1', '--model', 'fake/small');
    await streaming(ouid, chat);
    expect((await snapshot(ouid, chat)).info).toMatchObject({ model: 'fake/small', efforts: [{ id: 'off' }] });
    const types = () => pi.commands(chat).map((command) => command.type);
    expect(types().indexOf('set_model')).toBeLessThan(types().indexOf('prompt'));

    await ouid.run(['chat', 'interrupt', chat]);
    const stopped = await idle(ouid, chat);
    expect(stopped.text).toContain('! Stopped');
    expect(types()).toContain('abort');

    await ouid.call('chat:set-model', chat, 'fake/large');
    await until('the efforts follow the model', async () => (await snapshot(ouid, chat)).info.efforts?.length === 3);
    await ouid.call('chat:set-effort', chat, 'low');
    expect(pi.commands(chat).filter((command) => command.type.startsWith('set_'))).toMatchObject([
      { type: 'set_model', provider: 'fake', modelId: 'small' },
      { type: 'set_model', provider: 'fake', modelId: 'large' },
      { type: 'set_thinking_level', level: 'low' },
    ]);
    await ouid.run(['chat', 'send', chat, 'msg-2 #done']);
    expect(said((await idle(ouid, chat)).text)).toEqual(['msg-1', 'msg-2', 'reply 1']);
  }, 60_000);

  test('comes back on its pi session after the ouid restart waited for its turn', async () => {
    const pi = fakePi();
    const started = await start(pi);
    let ouid = started.ouid;
    const chat = await openPi(ouid, started.project, 'msg-1');
    await streaming(ouid, chat);
    const { agentSessionId } = (await snapshot(ouid, chat)).info;
    await ouid.call('ouid:restart');
    pi.release();
    expect(await ouid.exited).toBe(75);

    ouid = await startOuid(ouid.world, { env: pi.env });
    openWindow(ouid);
    const back = await idle(ouid, chat);
    expect(said(back.text)).toEqual(['msg-1', 'reply 1']);
    const resumed = pi.started()[1];
    expect(resumed.argv.slice(0, 3)).toEqual(['--mode', 'rpc', '--session']);
    expect(path.basename(resumed.argv[3])).toMatch(new RegExp(`_${agentSessionId}\\.jsonl$`));
    expect(resumed.sessionId).toBe(agentSessionId);
    expect(pi.commands(chat).map((command) => command.type)).toContain('get_messages');

    await ouid.run(['chat', 'send', chat, 'msg-2 #done']);
    await pi.waitForPrompt((prompt) => prompt.text.includes('msg-2'));
    expect(said((await idle(ouid, chat)).text)).toEqual(['msg-1', 'reply 1', 'msg-2', 'reply 1']);
    expect((await snapshot(ouid, chat)).info.agentSessionId).toBe(agentSessionId);
  }, 60_000);

  test('runs an automation as a turn of its own, done with what pi replied', async () => {
    const pi = fakePi();
    const { ouid } = await start(pi);
    await ouid.run([
      'automation',
      'create',
      'Inbox on pi',
      '--agent',
      'pi',
      '--sandbox',
      'host',
      '--endpoint',
      '--instructions',
      'Sort the inbox. #done',
    ]);
    await ouid.run(['automation', 'trigger', 'inbox-on-pi', '--id', 'one']);
    const run = await until(
      'the run ended',
      async () =>
        (
          await ouid.run<Array<{ wokeKey: string; outcome: string; summary: string | null }>>([
            'automation',
            'logs',
            'inbox-on-pi',
          ])
        ).find((entry) => entry.wokeKey === 'one' && entry.outcome !== 'running'),
      30_000,
    );
    expect(run).toMatchObject({ outcome: 'done', summary: 'reply 1' });
    expect(pi.received()[0].text).toContain('Sort the inbox.');
  }, 60_000);
});
