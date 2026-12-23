import { describe, expect, test } from 'vitest';
import { addProject, sleep, startOuid, until } from '../harness/ouid';
import { fakeAcpAgent } from '../harness/fakeAcp';
import { openWindow } from '../harness/window';
import { chatsOf, textOf } from './chats';

interface Follow {
  subject: string;
  chat: string;
}

interface Part {
  host: string;
  follows: Follow[];
}

const DIRECTOR = 'pty-director';
const WORKER = 'pty-worker';
const OTHER = 'pty-other';

describe('a message back to the chat that directs the sender', () => {
  test('is a report that follows nothing, as is one to the chat that opened the sender or to one of Chat’s conversations; anything else sets work', async () => {
    const ouid = await startOuid();
    const project = await addProject(ouid);
    openWindow(ouid);
    const agent = await fakeAcpAgent(ouid);
    const chats = chatsOf(ouid, agent, project);
    const messages: Array<{ from: string; to: string }> = [];
    ouid.onPush((channel, [message]) => {
      if (channel === 'orchestration:message') messages.push(message as { from: string; to: string });
    });
    const overview = async () =>
      (await ouid.call<{ parts: Part[] }>('orchestration:watch', 'acceptance-follows', true)).parts.find(
        (part) => part.host === 'local',
      )!.follows;
    expect(await overview()).toEqual([]);

    await chats.start(DIRECTOR, { label: 'Director' });
    await chats.start(WORKER, { label: 'Flake hunt' });
    await chats.start(OTHER, { label: 'Docs' });
    await ouid.call('settings:set-global', 'homeChat:agent', 'acp');
    await ouid.call('settings:set-global', 'homeChat:sandbox', 'none');
    const home = (await ouid.call<{ info: { id: string } }>('homeChat:new')).info.id;
    await chats.idle(home);

    await ouid.call(
      'chat:prompt',
      DIRECTOR,
      { text: `Hand it off.\n$ ouijit chat send ${WORKER} "Look into the flake."\n#done` },
      'auto',
    );
    await agent.waitForPrompt((p) => p.session === WORKER && textOf(p).includes('Look into the flake.'));
    expect(await chats.following(DIRECTOR)).toEqual([{ chat: WORKER, label: 'Flake hunt', status: 'running' }]);
    agent.release(WORKER);
    expect(await chats.told(DIRECTOR, 'Ouijit: ')).toBe(`Ouijit: Flake hunt, chat ${WORKER}, finished its turn.`);
    expect(messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ from: DIRECTOR, to: WORKER }),
        expect.objectContaining({ from: WORKER, to: DIRECTOR }),
      ]),
    );

    expect((await chats.as(WORKER, ['chat', 'send', DIRECTOR, 'It was a race in the build.'])).code).toBe(0);
    await agent.waitForPrompt((p) => p.session === DIRECTOR && textOf(p).includes('It was a race in the build.'));
    agent.release(DIRECTOR);
    await chats.idle(DIRECTOR);
    expect((await chats.following(DIRECTOR)).map((f) => 'chat' in f && f.chat)).toEqual([WORKER]);
    expect(await chats.following(WORKER)).toEqual([]);
    await sleep(500);
    expect(chats.news(WORKER)).toEqual([]);

    expect((await chats.as(WORKER, ['chat', 'send', home, 'Done with the flake. #done'])).code).toBe(0);
    await agent.waitForPrompt((p) => p.session === home && textOf(p).includes('Done with the flake.'));
    expect((await chats.as(OTHER, ['chat', 'follow', home])).code).toBe(0);
    expect(await chats.following(OTHER)).toEqual([]);
    expect(await chats.following(WORKER)).toEqual([]);

    expect((await chats.as(WORKER, ['chat', 'send', OTHER, 'Check the docs too. #done'])).code).toBe(0);
    expect((await chats.following(WORKER)).map((f) => 'chat' in f && f.chat)).toEqual([OTHER]);

    const opened = await chats.as<{ sessionId: string }>(DIRECTOR, [
      'chat',
      'open',
      '--agent',
      'acp',
      '--prompt',
      'Plan the billing work.',
    ]);
    expect(opened.code).toBe(0);
    const planner = opened.json.sessionId;
    await agent.waitForPrompt((p) => p.session === planner && textOf(p).includes('Plan the billing work.'));
    agent.release(planner);
    expect(await chats.told(DIRECTOR, planner)).toBe(
      `Ouijit: Plan the billing work., chat ${planner}, finished its turn.`,
    );
    expect((await chats.following(DIRECTOR)).map((f) => 'chat' in f && f.chat)).toEqual([WORKER, planner]);
    expect(
      (await ouid.cli(['chat', 'send', planner, 'Use the new rates. #done'], { session: 'pty-terminal' })).code,
    ).toBe(0);
    expect(await chats.told(DIRECTOR, 'a terminal set')).toMatch(
      new RegExp(`^Ouijit: a terminal set .* \\(chat ${planner}\\) work and follows it now\\.`),
    );
    expect((await chats.following(DIRECTOR)).map((f) => 'chat' in f && f.chat)).toEqual([WORKER]);
    await chats.idle(planner);
    expect((await chats.as(planner, ['chat', 'send', DIRECTOR, 'The plan is in PLAN.md. #done'])).code).toBe(0);
    await agent.waitForPrompt((p) => p.session === DIRECTOR && textOf(p).includes('The plan is in PLAN.md.'));
    expect(await chats.following(planner)).toEqual([]);

    const settled = [
      { subject: WORKER, chat: DIRECTOR },
      { subject: OTHER, chat: WORKER },
    ];
    const sameFollows = (follows: unknown[]) => expect(new Set(follows)).toEqual(new Set(settled));
    await until('the Overview shows the follows that remain', async () => {
      const follows = await overview();
      return follows.length === settled.length && follows;
    }).then(sameFollows);
    await ouid.call('orchestration:unwatch', 'acceptance-follows');
  });
});
