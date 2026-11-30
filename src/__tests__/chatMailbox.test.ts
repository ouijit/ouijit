import { describe, test, expect } from 'vitest';
import { Mailbox, type Check, type MailboxTarget, type Saved } from '../chat/mailbox';

const note = (text: string) => ({ kind: 'event' as const, text });

/** The conversation side, which the main process supplies; `saved` is what a restart would find. */
function target(overrides: Partial<MailboxTarget> & { current?: Map<string, boolean> } = {}) {
  const state = { saved: {} as Saved, log: [] as string[] };
  const { current, ...rest } = overrides;
  const full: MailboxTarget = {
    exists: () => true,
    ready: () => true,
    wake: () => {},
    send: async () => {},
    isCurrent: (check: Check) => current?.get(JSON.stringify(check)) ?? true,
    save: (saved) => (state.saved = JSON.parse(JSON.stringify(saved)) as Saved),
    log: (message) => state.log.push(message),
    ...rest,
  };
  return { full, state };
}

describe("what Chat is told while it can't take it", () => {
  test('arrives at once when it is free, together once it is free again, and not at all once it is gone', async () => {
    const sent: [string, string][] = [];
    const captions: string[][] = [];
    const ready = new Set(['a']);
    const exists = new Set(['a', 'b']);
    const woken: string[] = [];
    let release = () => {};
    const mailbox = new Mailbox(
      target({
        exists: (id) => exists.has(id),
        ready: (id) => ready.has(id),
        wake: (id) => void woken.push(id),
        send: (id, text, notes) => {
          sent.push([id, text]);
          captions.push(notes.map((n) => n.text));
          // Sending starts a turn: busy until the test ends it.
          ready.delete(id);
          return new Promise<void>((resolve) => (release = resolve));
        },
      }).full,
    );

    const first = mailbox.post('a', 'T-1 finished its turn.', note('T-1 finished its turn.'));
    // Arrives while the first is still going out, and while the turn it starts runs.
    await mailbox.post('a', 'T-2 is waiting on an approval.', note('T-2 is waiting on an approval.'));
    await mailbox.post('a', 'T-3 moved to In review.', note('T-3 moved to In review.'));
    release();
    await first;
    expect(sent).toEqual([['a', 'Ouijit: T-1 finished its turn.']]);

    ready.add('a');
    const second = mailbox.deliver('a');
    release();
    await second;
    // Each message keeps its own line for the person reading.
    expect(captions[1]).toEqual(['T-2 is waiting on an approval.', 'T-3 moved to In review.']);
    expect(sent[1]).toEqual([
      'a',
      'Ouijit: while you were busy or away:\n- T-2 is waiting on an approval.\n- T-3 moved to In review.',
    ]);

    // A conversation that is not running is started for what it is sent, and keeps it meanwhile, up to a point.
    for (let i = 1; i <= 52; i++) await mailbox.post('b', `event ${i}`, note(`event ${i}`));
    expect(woken).toContain('b');
    ready.add('b');
    const third = mailbox.deliver('b');
    release();
    await third;
    const [to, text] = sent[2];
    expect(to).toBe('b');
    expect(text.split('\n').slice(1, 2)).toEqual(['- event 3']);
    expect(text.endsWith('- event 52\n- and 2 earlier, no longer kept')).toBe(true);

    // Deleted, what was held for it goes with it.
    await mailbox.post('b', 'late news', note('late news'));
    exists.delete('b');
    await mailbox.deliver('b');
    exists.add('b');
    ready.add('b');
    await mailbox.deliver('b');
    expect(sent).toHaveLength(3);
  });

  test('drops what stopped being so while it waited, and wakes nobody for news that all went stale', async () => {
    const sent: string[] = [];
    const woken: string[] = [];
    let ready = false;
    const current = new Map<string, boolean>();
    const mailbox = new Mailbox(
      target({
        ready: () => ready,
        wake: (id) => void woken.push(id),
        send: async (_id, text) => void sent.push(text),
        current,
      }).full,
    );
    const question: Check = { request: { session: 'pty-642', id: 'r1' } };
    const finished: Check = { idle: 'pty-7' };

    // Chat is mid-turn: a worker's question waits for it, and Chat answers it in that same turn.
    await mailbox.post('chat', 'T-642 is waiting on an approval: Which one?', note('T-642 has a question'), question);
    await mailbox.post('chat', 'T-7 finished its turn.', note('T-7 finished its turn'), finished);
    await mailbox.post('chat', 'T-8 moved to In review.', note('T-8 moved to In review'));
    current.set(JSON.stringify(question), false);
    ready = true;
    await mailbox.deliver('chat');
    expect(sent).toEqual(['Ouijit: while you were busy or away:\n- T-7 finished its turn.\n- T-8 moved to In review.']);

    // Not running, it is not started for news that is no longer news.
    ready = false;
    woken.length = 0;
    await mailbox.post('chat', 'T-7 finished its turn.', note('T-7 finished its turn'), finished);
    current.set(JSON.stringify(finished), false);
    await mailbox.deliver('chat');
    ready = true;
    await mailbox.deliver('chat');
    expect(woken).toEqual(['chat']);
    expect(sent).toHaveLength(1);
  });

  test('keeps a batch that did not get through, starts Chat again for it, and sends it with what came meanwhile', async () => {
    const sent: string[] = [];
    const woken: string[] = [];
    let fail = true;
    const { full, state } = target({
      wake: (id) => void woken.push(id),
      send: async (_id, text) => {
        if (fail) throw new Error('The agent is not running');
        sent.push(text);
      },
    });
    const mailbox = new Mailbox(full);

    await mailbox.post('chat', 'T-1 finished its turn.', note('T-1 finished its turn'));
    expect(sent).toEqual([]);
    expect(woken).toEqual(['chat']);
    expect(state.log).toContain('not delivered, kept');

    fail = false;
    await mailbox.post('chat', 'T-2 moved to In review.', note('T-2 moved to In review'));
    expect(sent).toEqual(['Ouijit: while you were busy or away:\n- T-1 finished its turn.\n- T-2 moved to In review.']);
    expect(state.saved).toEqual({});
  });

  test('outlives a restart: what was held is sent by the next process, less what stopped being so', async () => {
    const before = target({ ready: () => false });
    const first = new Mailbox(before.full);
    await first.post('chat', 'T-1 finished its turn.', note('T-1 finished its turn'), { idle: 'pty-1' });
    await first.post('chat', 'T-1 is waiting on the user to run `make`.', note('T-1 asks you to run `make`'), {
      ask: 'ask-1',
    });
    await first.post('chat', 'T-2 moved to Done.', note('T-2 moved to Done'));

    // The next process knows nothing of asks made in this one.
    const sent: string[] = [];
    const after = target({
      send: async (_id, text) => void sent.push(text),
      current: new Map([[JSON.stringify({ ask: 'ask-1' }), false]]),
    });
    await new Mailbox(after.full).restore(before.state.saved);
    expect(sent).toEqual(['Ouijit: while you were busy or away:\n- T-1 finished its turn.\n- T-2 moved to Done.']);
    expect(after.state.log).toEqual(expect.arrayContaining(['restored', 'dropped, no longer so', 'delivered']));
    expect(after.state.saved).toEqual({});
  });
});
