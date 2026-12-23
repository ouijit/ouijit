import { describe, expect, test } from 'vitest';
import { addProject, createWorld, startOuid, until, type Ouid } from '../harness/ouid';
import { fakeOpencode, type FakeOpencode } from '../harness/fakeOpencode';
import { openWindow } from '../harness/window';
import { readChat, readUntil, said } from './read';

interface Snapshot {
  info: {
    status: string;
    statusDetail?: string;
    agentSessionId?: string;
    model?: string;
    models: Array<{ id: string; label: string }>;
    efforts?: Array<{ id: string }>;
    effort?: string;
  };
}

async function opencodeServer(): Promise<{ ouid: Ouid; agent: FakeOpencode; project: string }> {
  const world = createWorld();
  const agent = fakeOpencode(world);
  const ouid = await startOuid(world, { env: agent.env });
  openWindow(ouid);
  return { ouid, agent, project: await addProject(ouid) };
}

const idle = (ouid: Ouid, chat: string, what: string) =>
  readUntil(ouid, chat, what, (read) => read.info.status === 'idle');

const texts = (agent: FakeOpencode, chat: string) => agent.received(chat).map((message) => message.text);

describe('an opencode chat', () => {
  test('opened from the CLI streams its reply, takes in steered and queued messages in order, asks through chat answer, and stops on interrupt', async () => {
    const { ouid, agent, project } = await opencodeServer();
    expect(await ouid.call('chat:probe', 'opencode', project, true)).toMatchObject({
      installed: true,
      version: '2.1.4',
    });

    const { sessionId: chat } = await ouid.run<{ sessionId: string }>([
      'chat',
      'open',
      '--agent',
      'opencode',
      '--project',
      project,
      '--prompt',
      'msg-1 #done',
    ]);
    let read = await readUntil(
      ouid,
      chat,
      'the first reply',
      (r) => r.info.status === 'idle' && r.text.includes('reply 1'),
    );
    expect(read.info.agent).toBe('opencode');
    const [started] = agent.started();
    expect(started).toMatchObject({ session: chat, cwd: project, password: true });
    expect(started.args.slice(0, 2)).toEqual(['serve', '--stdio']);
    const instructions = agent.requests().find((r) => r.method === 'PUT' && r.path.includes('/instructions/entries/'));
    expect(instructions?.body.value).toContain('ouijit');

    await ouid.run(['chat', 'send', chat, 'msg-2']);
    await agent.waitForPrompt((message) => message.text === 'msg-2');
    await ouid.run(['chat', 'send', chat, 'msg-3']);
    await ouid.call('chat:prompt', chat, { text: 'msg-4' }, 'queue');
    read = await readChat(ouid, chat);
    expect(read.unread.map(({ text, delivery }) => [text, delivery])).toEqual([
      ['msg-3', 'steer'],
      ['msg-4', 'queued'],
    ]);
    expect(texts(agent, chat)).toEqual(['msg-1 #done', 'msg-2']);

    agent.release(chat);
    await agent.waitForPrompt((message) => message.text === 'msg-3');
    read = await until('the steered message is read', async () => {
      const r = await readChat(ouid, chat);
      return r.unread.length === 1 && r;
    });
    expect(read.info.status).toBe('running');
    expect(said(read.text)).toEqual(['msg-1', 'reply 1', 'msg-2', 'reply 2', 'msg-3', 'msg-4']);
    expect(read.unread.map(({ text }) => text)).toEqual(['msg-4']);

    agent.release(chat);
    await agent.waitForPrompt((message) => message.text === 'msg-4');
    expect(agent.received(chat).map(({ text, delivery }) => [text, delivery])).toEqual([
      ['msg-1 #done', 'prompt'],
      ['msg-2', 'prompt'],
      ['msg-3', 'steer'],
      ['msg-4', 'queue'],
    ]);
    await ouid.run(['chat', 'interrupt', chat]);
    read = await idle(ouid, chat, 'the turn stopped');
    expect(said(read.text)).toEqual(['msg-1', 'reply 1', 'msg-2', 'reply 2', 'msg-3', 'reply 3', 'msg-4']);
    expect(read.text.trim().endsWith('! Stopped')).toBe(true);
    expect(read.unread).toEqual([]);

    const command = '$ echo ran-$((40+2))';
    await ouid.run(['chat', 'send', chat, `msg-5 #ask #done\n${command}`]);
    read = await until('opencode asks', async () => {
      const r = await readChat(ouid, chat);
      return r.pending.length > 0 && r;
    });
    expect(read.info.status).toBe('awaiting');
    const [ask] = read.pending;
    expect(ask.title).toBe('bash echo ran-$((40+2))');
    expect(ask.options.map((option) => [option.id, option.kind])).toEqual([
      ['once', 'allow_once'],
      ['always', 'allow_always'],
      ['reject', 'reject_once'],
    ]);
    await ouid.run(['chat', 'answer', chat, ask.id, '--option', 'once']);
    read = await idle(ouid, chat, 'the allowed command ran');
    expect(read.text).toContain('[completed] echo ran-$((40+2))');
    expect(read.text).toContain('reply 4 (permission once)\nran-42');

    await ouid.run(['chat', 'send', chat, `msg-6 #ask #done\n${command}`]);
    const second = await until('opencode asks again', async () => (await readChat(ouid, chat)).pending[0]);
    await ouid.run(['chat', 'answer', chat, second.id, '--option', 'reject', '--message', 'not now']);
    read = await idle(ouid, chat, 'the rejected turn ended');
    expect(read.text).toContain('permission rejected');
    expect(agent.permissions()).toEqual([
      { session: chat, decision: 'once', message: null },
      { session: chat, decision: 'reject', message: 'not now' },
    ]);
  });

  test('started over the socket lists its models, takes a model and effort, and resumes its conversation after ouid restarts', async () => {
    const server = await opencodeServer();
    const { agent, project } = server;
    let { ouid } = server;
    const start = (id: string, model: string) =>
      ouid.call('chat:start', { id, agent: 'opencode', projectPath: project, cwd: project, taskId: null, model });
    await start('pty-refused', 'omega');
    const refused = await until('the start is refused', async () => {
      const s = await ouid.call<Snapshot>('chat:snapshot', 'pty-refused');
      return s.info.status !== 'starting' && s;
    });
    expect(refused.info).toMatchObject({
      status: 'error',
      statusDetail: 'No model called omega for opencode. Choose one of: fake/alpha, fake/beta',
    });

    const chat = 'pty-opencode';
    await start(chat, 'Beta');
    let snapshot = await until('the models are listed', async () => {
      const s = await ouid.call<Snapshot>('chat:snapshot', chat);
      return s.info.model === 'fake/beta' && s;
    });
    expect(snapshot.info.models.map((model) => [model.id, model.label])).toEqual([
      ['fake/alpha', 'Alpha'],
      ['fake/beta', 'Beta'],
    ]);
    await ouid.call('chat:set-model', chat, 'fake/alpha');
    snapshot = await ouid.call<Snapshot>('chat:snapshot', chat);
    expect(snapshot.info.efforts?.map((effort) => effort.id)).toEqual(['low', 'high']);
    await ouid.call('chat:set-effort', chat, 'high');
    await ouid.call('chat:prompt', chat, { text: 'msg-1 #done' }, 'auto');
    await idle(ouid, chat, 'the first turn ended');
    expect(agent.received(chat).at(-1)?.model).toEqual({ providerID: 'fake', id: 'alpha', variant: 'high' });
    const agentSession = (await ouid.call<Snapshot>('chat:snapshot', chat)).info.agentSessionId;

    await ouid.call('chat:prompt', chat, { text: 'msg-2' }, 'auto');
    await agent.waitForPrompt((message) => message.text === 'msg-2');
    await ouid.call('ouid:restart');
    agent.release(chat);
    expect(await ouid.exited).toBe(75);

    ouid = await startOuid(ouid.world, { env: agent.env });
    openWindow(ouid);
    let read = await until('the chat is back', async () => {
      const back = await readChat(ouid, chat);
      return back.info.status === 'idle' && back;
    });
    expect(said(read.text)).toEqual(['msg-1', 'reply 1', 'msg-2', 'reply 2']);
    expect(agent.started().filter((started) => started.session === chat)).toHaveLength(2);
    const sessionsCreated = agent
      .requests()
      .filter((r) => r.session === chat && r.method === 'POST' && r.path === '/api/session');
    expect(sessionsCreated).toHaveLength(1);
    snapshot = await until('the model is read back', async () => {
      const s = await ouid.call<Snapshot>('chat:snapshot', chat);
      return s.info.model && s;
    });
    expect(snapshot.info).toMatchObject({ agentSessionId: agentSession, model: 'fake/alpha', effort: 'high' });

    await ouid.run(['chat', 'send', chat, 'msg-3 #done']);
    read = await readUntil(
      ouid,
      chat,
      'the resumed turn ended',
      (r) => r.info.status === 'idle' && r.text.includes('msg-3'),
    );
    expect(said(read.text)).toEqual(['msg-1', 'reply 1', 'msg-2', 'reply 2', 'msg-3', 'reply 1']);
    expect(
      agent
        .requests()
        .filter((r) => r.session === chat && r.path.endsWith('/prompt'))
        .map((r) => r.path),
    ).toEqual(Array(3).fill(`/api/session/${agentSession}/prompt`));
  });

  test('runs an automation', async () => {
    const { ouid, agent } = await opencodeServer();
    await ouid.run([
      'automation',
      'create',
      'Ask opencode',
      '--agent',
      'opencode',
      '--sandbox',
      'host',
      '--endpoint',
      '--instructions',
      'msg-1 #done',
    ]);
    await ouid.run(['automation', 'trigger', 'ask-opencode', '--id', 'go']);
    const run = await until(
      'the run ended',
      async () =>
        (
          await ouid.run<Array<{ wokeKey: string; outcome: string; summary: string | null }>>([
            'automation',
            'logs',
            'ask-opencode',
          ])
        ).find((r) => r.wokeKey === 'go' && r.outcome !== 'running'),
      30_000,
    );
    expect(run).toMatchObject({ outcome: 'done', summary: 'reply 1' });
    expect(agent.received().some((message) => message.text.includes('msg-1'))).toBe(true);
  });
});
