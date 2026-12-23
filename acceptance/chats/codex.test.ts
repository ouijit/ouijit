import { describe, expect, test } from 'vitest';
import { addProject, createWorld, startOuid, until, type Ouid } from '../harness/ouid';
import { installFakeCodex, type FakeCodex } from '../harness/fakeCodex';
import { openWindow } from '../harness/window';
import { readChat, said } from './read';

interface Snapshot {
  info: {
    status: string;
    agent: string;
    label?: string;
    agentSessionId: string | null;
    model?: string;
    models: Array<{ id: string; label: string }>;
    efforts: Array<{ id: string }>;
    modes: Array<{ id: string }>;
    mode?: string;
    capabilities: Record<string, boolean>;
  };
  nodes: Array<{ kind: string; text?: string; status?: string; title?: string; output?: string }>;
}

async function codexWorld(): Promise<{ ouid: Ouid; codex: FakeCodex; project: string }> {
  const world = createWorld();
  const codex = installFakeCodex(world);
  const ouid = await startOuid(world, { env: codex.env });
  openWindow(ouid);
  return { ouid, codex, project: await addProject(ouid) };
}

const snapshot = (ouid: Ouid, id: string) => ouid.call<Snapshot>('chat:snapshot', id);

const idle = (ouid: Ouid, id: string, what: string) =>
  until(
    what,
    async () => {
      const read = await readChat(ouid, id);
      return read.info.status === 'idle' && read;
    },
    20_000,
  );

const openCodex = async (ouid: Ouid, project: string, ...flags: string[]) =>
  (await ouid.run<{ sessionId: string }>(['chat', 'open', '--agent', 'codex', '--project', project, ...flags]))
    .sessionId;

describe('a codex chat', () => {
  test('streams its reply, takes a steered message at its next step, asks before a command, and stops or is redirected when interrupted', async () => {
    const { ouid, codex, project } = await codexWorld();
    const chat = await openCodex(ouid, project, '--prompt', 'msg-1');

    let read = await until('the reply streams while the turn runs', async () => {
      const now = await readChat(ouid, chat);
      return now.info.status === 'running' && now.text.includes('reply 1') && now;
    });
    expect(read.info.agent).toBe('codex');
    expect(codex.calls().find((call) => call.args[0] === 'app-server')?.env.OUIJIT_SESSION_ID).toBe(chat);

    await ouid.run(['chat', 'send', chat, 'msg-2']);
    await codex.waitFor((message) => message.method === 'turn/steer' && message.text === 'msg-2');
    read = await readChat(ouid, chat);
    expect(read.unread.map(({ text, delivery }) => ({ text, delivery }))).toEqual([
      { text: 'msg-2', delivery: 'steer' },
    ]);
    codex.release(chat);
    read = await idle(ouid, chat, 'the steered turn ends');
    expect(said(read.text)).toEqual(['msg-1', 'reply 1', 'msg-2', 'reply 2']);
    expect(read.unread).toEqual([]);

    await ouid.run(['chat', 'send', chat, 'msg-3\n$ echo allowed-run #ask #done\n$ echo declined-run']);
    const asked = async (command: string) =>
      until(`codex asks to run ${command}`, async () =>
        (await readChat(ouid, chat)).pending.find((p) => p.title.includes(command)),
      );
    const first = await asked('allowed-run');
    expect(first.options.map((option) => [option.id, option.kind])).toEqual([
      ['accept', 'allow_once'],
      ['acceptForSession', 'allow_always'],
      ['decline', 'reject_once'],
    ]);
    expect((await readChat(ouid, chat)).info.status).toBe('awaiting');
    await ouid.run(['chat', 'answer', chat, first.id, '--option', 'accept']);
    const second = await asked('declined-run');
    await ouid.run(['chat', 'answer', chat, second.id, '--option', 'decline']);
    read = await idle(ouid, chat, 'the asking turn ends');
    expect(codex.approvals().map(({ decision }) => decision)).toEqual(['accept', 'decline']);
    expect(read.pending).toEqual([]);
    const tools = (await snapshot(ouid, chat)).nodes.filter((node) => node.kind === 'tool_call');
    expect(tools.map((tool) => [tool.status, tool.output?.trim()])).toEqual([
      ['completed', 'allowed-run'],
      ['declined', ''],
    ]);
    expect(read.text).toContain('reply 3\nallowed-run\n[declined] echo declined-run');

    await ouid.run(['chat', 'send', chat, 'msg-4']);
    await codex.waitFor((message) => message.text === 'msg-4');
    await ouid.run(['chat', 'send', chat, 'msg-5', '--interrupt']);
    await codex.waitFor((message) => message.method === 'turn/start' && message.text === 'msg-5');
    await ouid.run(['chat', 'interrupt', chat]);
    read = await idle(ouid, chat, 'the interrupted turn ends');
    expect(codex.requests('turn/interrupt')).toHaveLength(2);
    const transcript = read.text;
    expect(transcript.indexOf('msg-4')).toBeLessThan(transcript.indexOf('! Stopped'));
    expect(transcript.indexOf('! Stopped')).toBeLessThan(transcript.indexOf('msg-5'));
    expect(transcript.lastIndexOf('! Stopped')).toBeGreaterThan(transcript.indexOf('msg-5'));
    expect(codex.received(chat).map((message) => message.text.split('\n')[0])).toEqual([
      'msg-1',
      'msg-2',
      'msg-3',
      'msg-4',
      'msg-5',
    ]);
  }, 60_000);

  test('lists the models it has, starts on one chosen before its first message, refuses one it lacks, and sends what is set later with the next turn', async () => {
    const { ouid, codex, project } = await codexWorld();
    const chat = await openCodex(ouid, project, '--model', 'GPT Fake Mini', '--prompt', 'msg-1 #done');
    await idle(ouid, chat, 'the first turn ends');
    expect(codex.received(chat)[0]).toMatchObject({ text: 'msg-1 #done', model: 'gpt-fake-mini' });
    const { info } = await snapshot(ouid, chat);
    expect(info.models.map((model) => model.id)).toEqual(['gpt-fake', 'gpt-fake-mini']);
    expect(info.model).toBe('gpt-fake-mini');
    expect(info.modes.map((mode) => mode.id)).toEqual(['untrusted', 'on-request', 'never', 'full-access']);
    expect(info.mode).toBe('on-request');
    expect(info.capabilities).toMatchObject({ steer: true, queue: false, interrupt: true, models: true });

    const refused = await ouid.cli(['chat', 'open', '--agent', 'codex', '--project', project, '--model', 'gpt-nope']);
    expect(refused.code).not.toBe(0);
    expect(refused.stderr).toContain('No model called gpt-nope for Codex. Choose one of: gpt-fake, gpt-fake-mini');

    await ouid.call('chat:set-model', chat, 'gpt-fake');
    await until('the efforts follow the model', async () => (await snapshot(ouid, chat)).info.efforts.length === 3);
    await ouid.call('chat:set-effort', chat, 'high');
    await ouid.call('chat:set-mode', chat, 'full-access');
    await ouid.run(['chat', 'send', chat, 'msg-2 #done']);
    await idle(ouid, chat, 'the second turn ends');
    expect(codex.received(chat)[1]).toMatchObject({
      text: 'msg-2 #done',
      model: 'gpt-fake',
      effort: 'high',
      approvalPolicy: 'never',
      sandboxPolicy: { type: 'dangerFullAccess' },
    });
  }, 60_000);

  test('started with no task is named by a codex one-shot, and resumes its thread, history whole, after ouid restarts', async () => {
    const world = await codexWorld();
    const { codex, project } = world;
    let ouid = world.ouid;
    const chat = 'pty-codex-resumed';
    await ouid.call('chat:start', { id: chat, agent: 'codex', projectPath: project, cwd: project, taskId: null });
    await ouid.run(['chat', 'send', chat, 'msg-1 #done']);
    await idle(ouid, chat, 'the first turn ends');
    await until('the one-shot names it', async () => (await snapshot(ouid, chat)).info.label === 'About msg-1');
    const exec = codex.calls().find((call) => call.args[0] === 'exec');
    expect(exec?.args.slice(0, 5)).toEqual(['exec', '--ephemeral', '--skip-git-repo-check', '-s', 'read-only']);
    const thread = (await snapshot(ouid, chat)).info.agentSessionId;
    expect(thread).toBeTruthy();

    await ouid.call('ouid:restart');
    expect(await ouid.exited).toBe(75);
    ouid = await startOuid(ouid.world, { env: codex.env });
    await ouid.run(['chat', 'send', chat, 'msg-2 #done']);
    const read = await until('the resumed turn ends', async () => {
      const now = await readChat(ouid, chat);
      return now.info.status === 'idle' && now.text.includes('reply 2') && now;
    });
    expect(said(read.text)).toEqual(['msg-1', 'reply 1', 'msg-2', 'reply 2']);
    expect(codex.requests('thread/resume').map((request) => request.params?.threadId)).toEqual([thread]);
    expect(codex.received(chat).map((message) => message.thread)).toEqual([thread, thread]);
    expect((await snapshot(ouid, chat)).info.label).toBe('About msg-1');
  }, 60_000);

  test('runs an automation: a fresh session told what woke it, Done with its reply', async () => {
    const { ouid, codex } = await codexWorld();
    const automation = (...args: string[]) => ouid.run<{ id: string }>(['automation', ...args]);
    await automation(
      'create',
      'Inbox',
      '--agent',
      'codex',
      '--sandbox',
      'host',
      '--endpoint',
      '--instructions',
      'File it. #done',
    );
    await automation('trigger', 'inbox', '--payload', 'a.pdf', '--id', 'one');
    const run = await until(
      'the run ends',
      async () =>
        (
          await ouid.run<Array<{ outcome: string; summary: string | null; sessionId: string | null; wokeKey: string }>>(
            ['automation', 'logs', 'inbox'],
          )
        ).find((r) => r.wokeKey === 'one' && r.outcome !== 'running'),
      30_000,
    );
    expect(run).toMatchObject({ outcome: 'done', summary: 'reply 1' });
    const [message] = codex.received(run.sessionId!);
    expect(message.text).toContain('Ouijit: a run of the automation "Inbox".');
    expect(message.text).toContain('File it. #done');
  }, 60_000);
});
