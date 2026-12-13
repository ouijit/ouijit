import { describe, test, expect, vi, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import { closeOpenMarkup, useReveal } from '../../components/chat/useReveal';
import { ChatTurns } from '../../components/chat/ChatTurns';
import type { ChatNode } from '../../chat/model';

afterEach(() => vi.useRealTimers());

describe('a message arriving while you watch', () => {
  test('is revealed a character at a time at an even pace that keeps up with the agent, and history shows whole', () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'performance'] });
    const words = Array.from({ length: 40 }, (_, i) => `word${i}`).join(' ');
    const { result, rerender } = renderHook(({ text }) => useReveal(text, true), {
      initialProps: { text: words.slice(0, 200) },
    });
    expect(result.current).toBe('');

    act(() => vi.advanceTimersByTime(1000));
    // About 120 characters a second, and moving every frame rather than a word at a time.
    expect(result.current.length).toBeGreaterThan(105);
    expect(result.current.length).toBeLessThan(140);
    expect(words.startsWith(result.current)).toBe(true);
    const before16 = result.current.length;
    act(() => vi.advanceTimersByTime(16));
    expect(result.current.length - before16).toBeLessThanOrEqual(3);

    // Far behind, it catches up quickly, but never past the ceiling.
    const long = words.repeat(8);
    rerender({ text: long });
    const before = result.current.length;
    act(() => vi.advanceTimersByTime(1000));
    const gained = result.current.length - before;
    expect(gained).toBeGreaterThan(200);
    expect(gained).toBeLessThanOrEqual(410);

    // A frame stamped before the reveal began never shows text it has not reached.
    const early = renderHook(() => useReveal('one two three four five six', true));
    const now = performance.now();
    act(() => {
      vi.advanceTimersByTime(0);
    });
    vi.spyOn(performance, 'now').mockReturnValue(now + 50);
    const stale = renderHook(() => useReveal('one two three four five six', true));
    act(() => vi.advanceTimersByTime(16));
    expect(stale.result.current.length).toBeLessThan(5);
    vi.mocked(performance.now).mockRestore();
    expect(early.result.current.length).toBeLessThan(5);

    const history = renderHook(() => useReveal(long, false));
    expect(history.result.current).toBe(long);
  });
});

describe('several things said while you watch', () => {
  test('arrive in order: nothing after a message still being revealed shows until it has caught up', () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'performance', 'Date'] });
    const at = Date.now();
    const first = `First part. ${'one two three four '.repeat(20)}end of first.`;
    const second = `Second part. ${'five six seven eight '.repeat(20)}end of second.`;
    const nodes = [
      { kind: 'user_message', id: 'u', parentId: null, createdAt: at, text: 'Go', attachments: [], delivery: 'prompt' },
      { kind: 'assistant_message', id: 'a1', parentId: null, createdAt: at, text: first, status: 'completed' },
      {
        kind: 'tool_call',
        id: 't1',
        parentId: null,
        createdAt: at,
        tool: 'command',
        title: 'git log',
        status: 'completed',
        files: [],
        output: '',
      },
      { kind: 'assistant_message', id: 'a2', parentId: null, createdAt: at, text: second, status: 'completed' },
    ] as ChatNode[];
    const context = { cardId: 'home-1', children: new Map(), canEdit: false, onEdit: () => {} };
    // The turn is under way when what it says arrives.
    const { rerender } = render(<ChatTurns nodes={nodes.slice(0, 1)} context={context} busy />);
    rerender(<ChatTurns nodes={nodes} context={context} busy />);
    rerender(<ChatTurns nodes={nodes} context={context} busy={false} />);

    act(() => vi.advanceTimersByTime(500));
    expect(screen.getByText(/^First part\./)).toBeTruthy();
    expect(screen.queryByText(/end of first/)).toBeNull();
    expect(screen.queryByRole('button', { name: /Ran 1 command/ })).toBeNull();
    expect(screen.queryByText(/Second part/)).toBeNull();

    // What the reader sends meanwhile shows at once, below what is still being revealed.
    const sent = {
      kind: 'user_message',
      id: 'u2',
      parentId: null,
      createdAt: at,
      text: 'And the tests?',
      attachments: [],
      delivery: 'queued',
    } as ChatNode;
    rerender(<ChatTurns nodes={[...nodes, sent]} context={context} busy={false} />);
    expect(screen.getByText('And the tests?')).toBeTruthy();
    expect(screen.queryByText(/Second part/)).toBeNull();

    act(() => vi.advanceTimersByTime(5000));
    expect(screen.getByText(/end of first/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Ran 1 command/ })).toBeTruthy();
    act(() => vi.advanceTimersByTime(200));
    expect(screen.getByText(/^Second/)).toBeTruthy();
    act(() => vi.advanceTimersByTime(5000));
    expect(screen.getByText(/end of second/)).toBeTruthy();
  });
});

describe('opening a conversation', () => {
  test('shows what was already said whole, including history its agent sends again as it resumes', () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'performance', 'Date'] });
    const said = (id: string, text: string) =>
      ({ kind: 'assistant_message', id, parentId: null, createdAt: Date.now(), text, status: 'completed' }) as ChatNode;
    const context = { cardId: 'home-1', children: new Map(), canEdit: false, onEdit: () => {} };
    const { rerender } = render(
      <ChatTurns nodes={[said('a1', 'Already said before you opened it.')]} context={context} busy={false} />,
    );
    expect(screen.getByText('Already said before you opened it.')).toBeTruthy();

    // Resuming, the agent re-sends its history under new ids and fresh times, before any turn.
    rerender(<ChatTurns nodes={[said('h1', 'Already said before you opened it.')]} context={context} busy={false} />);
    expect(screen.getByText('Already said before you opened it.')).toBeTruthy();
    // And a turn starting later does not replay it.
    rerender(<ChatTurns nodes={[said('h1', 'Already said before you opened it.')]} context={context} busy />);
    expect(screen.getByText('Already said before you opened it.')).toBeTruthy();
  });
});

describe('a reply that arrives while you are away', () => {
  test('shows whole when you come back, as does one you left mid-reveal', () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'performance', 'Date'] });
    const said = (id: string, text: string) =>
      ({ kind: 'assistant_message', id, parentId: null, createdAt: Date.now(), text, status: 'completed' }) as ChatNode;
    const long = (label: string) => `${label} ${'one two three four '.repeat(30)}end of ${label}.`;
    const context = { cardId: 'home-1', children: new Map(), canEdit: false, onEdit: () => {} };
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const { rerender } = render(<ChatTurns nodes={[]} context={context} busy />);

    rerender(<ChatTurns nodes={[said('a1', long('first'))]} context={context} busy />);
    act(() => vi.advanceTimersByTime(300));
    expect(screen.queryByText(/end of first/)).toBeNull();

    visibility.mockReturnValue('hidden');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    rerender(<ChatTurns nodes={[said('a1', long('first')), said('a2', long('second'))]} context={context} busy />);
    rerender(
      <ChatTurns nodes={[said('a1', long('first')), said('a2', long('second'))]} context={context} busy={false} />,
    );

    visibility.mockReturnValue('visible');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(screen.getByText(/end of first/)).toBeTruthy();
    expect(screen.getByText(/end of second/)).toBeTruthy();
    visibility.mockRestore();
  });
});

describe('formatting cut off mid-reveal', () => {
  test('renders as it will once whole, rather than as its markers', () => {
    expect(closeOpenMarkup('Run `ouijit pro')).toBe('Run `ouijit pro`');
    expect(closeOpenMarkup('This is **impor')).toBe('This is **impor**');
    expect(closeOpenMarkup('Half a marker *')).toBe('Half a marker ');
    expect(closeOpenMarkup('```bash\necho hi')).toBe('```bash\necho hi\n```');
    expect(closeOpenMarkup('`a` and **b** done')).toBe('`a` and **b** done');
    expect(closeOpenMarkup('```\n**x\n```\nafter **bo')).toBe('```\n**x\n```\nafter **bo**');
  });
});

describe('a turn still working', () => {
  test('says how long its current step has run, opens to every step so far, and stays open as it ends', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'setTimeout', 'Date'] });
    const at = Date.now();
    const step = (id: string, title: string, start: number, extra: object) =>
      ({
        kind: 'tool_call',
        id,
        parentId: null,
        createdAt: at + start,
        tool: 'command',
        title,
        command: 'npm test',
        files: [],
        output: '',
        ...extra,
      }) as ChatNode;
    const opener = {
      kind: 'user_message',
      id: 'u',
      parentId: null,
      createdAt: at,
      text: 'Go',
      attachments: [],
      delivery: 'prompt',
    } as ChatNode;
    const lint = step('t1', 'Run lint', 0, { status: 'completed', endedAt: at + 300_000 });
    const tests = (extra: object) => step('t2', 'Run driver tests', 300_000, extra);
    const context = { cardId: 'card-1', children: new Map(), canEdit: false, onEdit: () => {} };
    const running = [opener, lint, tests({ status: 'running', output: 'one\ntwo\nthree\nfour\n ✓ codex compacted\n' })];
    act(() => vi.setSystemTime(at + 420_000));
    const { rerender } = render(<ChatTurns nodes={running} context={context} busy />);

    // Closed, the line names the step and its own two minutes, not the turn's seven.
    const line = () => screen.getByRole('status', { name: 'Working' });
    expect(line().textContent).toBe('Run driver tests · 2m');

    // Opened, it still names the step, now with the turn's total, over every step so far;
    // the running command shows its latest output.
    act(() => screen.getByRole('button', { expanded: false }).click());
    expect(line().textContent).toBe('Run driver tests · 7m');
    expect(screen.getByRole('button', { name: /Run lint\s?· 5m/ })).toBeTruthy();
    const tail = [...document.querySelectorAll('pre')].map((pre) => pre.textContent);
    expect(tail).toEqual(['two\nthree\nfour\n ✓ codex compacted']);

    // Done, it is the fold, still open where the reader left it.
    const done = [opener, lint, tests({ status: 'completed', endedAt: at + 480_000, output: 'all passed' })];
    rerender(<ChatTurns nodes={done} context={context} busy={false} />);
    expect(screen.queryByRole('status', { name: 'Working' })).toBeNull();
    expect(screen.getByRole('button', { name: /Ran 2 commands\s?· 8m/, expanded: true })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Run driver tests\s?· 3m/ })).toBeTruthy();
    vi.useRealTimers();
  });
});

describe("the working line's phrase", () => {
  test('names steps and short remarks, and never quotes a thought or a remark that runs on', () => {
    const at = Date.now();
    const context = { cardId: 'card-1', children: new Map(), canEdit: false, onEdit: () => {} };
    const opener = {
      kind: 'user_message',
      id: 'u',
      parentId: null,
      createdAt: at,
      text: 'Go',
      attachments: [],
      delivery: 'prompt',
    } as ChatNode;
    const thought = {
      kind: 'reasoning',
      id: 'r',
      parentId: null,
      createdAt: at,
      text: "I'm checking whether a background bash task gets a subagent node under the Bash tool call, which would explain it.",
      status: 'completed',
    } as ChatNode;
    const remark = (text: string) =>
      ({
        kind: 'assistant_message',
        id: `a-${text.length}`,
        parentId: null,
        createdAt: at,
        text,
        status: 'completed',
      }) as ChatNode;
    const line = () => screen.getByRole('status', { name: 'Working' }).textContent;

    const { unmount } = render(<ChatTurns nodes={[opener, thought]} context={context} busy />);
    expect(line()).toBe('Thinking');
    unmount();
    render(<ChatTurns nodes={[opener, remark('Checking the tests.')]} context={context} busy />);
    expect(line()).toBe('Checking the tests.');
    cleanup();
    render(
      <ChatTurns
        nodes={[
          opener,
          remark('The compaction lands after the message, so it is folded into that turn and never shown.'),
        ]}
        context={context}
        busy
      />,
    );
    expect(line()).toBe('Thinking');
  });

  test('stays up as long as it takes to read, so a longer one stays longer', () => {
    vi.useFakeTimers();
    const at = Date.now();
    const context = { cardId: 'card-1', children: new Map(), canEdit: false, onEdit: () => {} };
    const opener = {
      kind: 'user_message',
      id: 'u',
      parentId: null,
      createdAt: at,
      text: 'Go',
      attachments: [],
      delivery: 'prompt',
    } as ChatNode;
    const remark = (id: string, text: string) =>
      ({ kind: 'assistant_message', id, parentId: null, createdAt: at, text, status: 'completed' }) as ChatNode;
    const line = () => screen.getByRole('status', { name: 'Working' }).textContent;
    const phrase = (text: string) => new RegExp(`^${text.replace('.', '\\.')}`);
    const said = (...nodes: ChatNode[]) => <ChatTurns nodes={[opener, ...nodes]} context={context} busy />;

    const short = remark('a', 'Checking the tests.');
    const long = remark('b', 'Now reading how the sandbox profile gets loaded.');
    const { rerender } = render(said(short));
    rerender(said(short, long));
    expect(line()).toMatch(phrase('Checking the tests.'));
    act(() => vi.advanceTimersByTime(1_600));
    expect(line()).toMatch(phrase('Now reading how the sandbox profile gets loaded.'));

    rerender(said(short, long, remark('c', 'Done reading.')));
    act(() => vi.advanceTimersByTime(1_600));
    expect(line()).toMatch(phrase('Now reading how the sandbox profile gets loaded.'));
    act(() => vi.advanceTimersByTime(1_500));
    expect(line()).toMatch(phrase('Done reading.'));
    vi.useRealTimers();
  });
});

describe('a step in an opened fold', () => {
  test('reads as its title with its time right after, and shows trouble in place of its tool icon', () => {
    const at = Date.now();
    const context = { cardId: 'card-1', children: new Map(), canEdit: false, onEdit: () => {} };
    const step = (id: string, title: string, status: string, ms: number) =>
      ({
        kind: 'tool_call',
        id,
        parentId: null,
        createdAt: at,
        endedAt: at + ms,
        tool: 'command',
        title,
        command: 'git push',
        status,
        files: [],
        output: '',
      }) as ChatNode;
    const nodes = [
      {
        kind: 'user_message',
        id: 'u',
        parentId: null,
        createdAt: at,
        text: 'Ship it',
        attachments: [],
        delivery: 'prompt',
      },
      step('t1', 'Push prntc main and check the deploy run', 'completed', 13_000),
      step('t2', 'Run the smoke test', 'failed', 4_000),
      {
        kind: 'assistant_message',
        id: 'a',
        parentId: null,
        createdAt: at,
        text: 'Pushed; the smoke test failed.',
        status: 'completed',
      },
    ] as ChatNode[];
    render(<ChatTurns nodes={nodes} context={context} busy={false} />);
    fireEvent.click(screen.getByRole('button', { name: /^Ran 2 commands/ }));

    const pushed = screen.getByRole('button', { name: /^Push prntc main/ });
    expect(pushed.textContent).toBe('Push prntc main and check the deploy run · 13s');
    expect(within(pushed).queryByRole('img')).toBeNull();

    const smoke = screen.getByRole('button', { name: /Run the smoke test/ });
    expect(smoke.textContent).toBe('Run the smoke test · 4s');
    expect(within(smoke).getByRole('img', { name: 'Failed' })).toBeTruthy();
  });
});

describe('subagents in an opened fold', () => {
  test('read like steps: trouble in place of their icon, time and step count right after the task, no done mark', () => {
    const at = Date.now();
    const launch = (n: number, status: string, endedAt?: number): ChatNode[] => [
      {
        kind: 'tool_call',
        id: `agent${n}`,
        parentId: null,
        createdAt: at,
        endedAt,
        tool: 'subagent',
        title: `Agent ${n}`,
        status,
        files: [],
        output: '',
      } as ChatNode,
      { kind: 'subagent', id: `task${n}`, parentId: `agent${n}`, createdAt: at, title: `Survey module ${n}`, status },
    ];
    const step = (n: number, endedAt: number): ChatNode =>
      ({
        kind: 'tool_call',
        id: `agent${n}-step`,
        parentId: `agent${n}`,
        createdAt: at,
        endedAt,
        tool: 'read',
        title: `Read module${n}/index.ts`,
        status: 'completed',
        files: [],
        output: '',
      }) as ChatNode;
    // Agent 1 was launched in the background: its call ended at once, its last step 20s in.
    const all = [
      {
        kind: 'user_message',
        id: 'u',
        parentId: null,
        createdAt: at,
        text: 'Survey',
        attachments: [],
        delivery: 'prompt',
      },
      ...launch(1, 'completed', at + 1_000),
      step(1, at + 20_000),
      ...launch(2, 'failed', at + 5_000),
      ...launch(3, 'interrupted', at + 8_000),
      { kind: 'assistant_message', id: 'a', parentId: null, createdAt: at, text: 'Surveyed.', status: 'completed' },
    ] as ChatNode[];
    const children = new Map<string | null, ChatNode[]>();
    for (const node of all) children.set(node.parentId, [...(children.get(node.parentId) ?? []), node]);
    const context = { cardId: 'card-1', children, canEdit: false, onEdit: () => {} };
    render(<ChatTurns nodes={children.get(null)!} context={context} busy={false} />);
    fireEvent.click(screen.getByRole('button', { name: /^3 subagents/ }));

    const group = screen.getByRole('button', { name: /^Failed\s?3 subagents/ });
    expect(within(group).getByRole('img', { name: 'Failed' })).toBeTruthy();
    fireEvent.click(group);

    const done = screen.getByRole('button', { name: /^Survey module 1/ });
    expect(done.textContent).toBe('Survey module 1 · 20s1 step');
    expect(within(done).queryByRole('img')).toBeNull();
    expect(done.lastElementChild?.textContent).toBe('1 step');

    const failed = screen.getByRole('button', { name: /Survey module 2/ });
    expect(failed.textContent).toBe('Survey module 2 · 5s');
    expect(within(failed).getByRole('img', { name: 'Failed' })).toBeTruthy();
    expect(
      within(screen.getByRole('button', { name: /Survey module 3/ })).getByRole('img', { name: 'Stopped' }),
    ).toBeTruthy();
  });
});

describe('a failure partway through a turn', () => {
  test('shows where it happened, with the work that carried on after it below it', () => {
    const at = Date.now();
    const node = (extra: object) => ({ parentId: null, createdAt: at, ...extra }) as ChatNode;
    const step = (id: string, title: string) =>
      node({
        kind: 'tool_call',
        id,
        tool: 'command',
        title,
        command: title,
        files: [],
        output: '',
        status: 'completed',
      });
    const nodes = [
      node({ kind: 'user_message', id: 'u', text: 'Build it', attachments: [], delivery: 'prompt' }),
      step('t1', 'npm run make'),
      node({ kind: 'notice', id: 'n1', level: 'error', text: 'Claude: server_error' }),
      step('t2', 'npm run make again'),
      node({ kind: 'assistant_message', id: 'a1', text: 'Built on the second try.', status: 'completed' }),
    ];
    const context = { cardId: 'card-1', children: new Map(), canEdit: false, onEdit: () => {} };
    render(<ChatTurns nodes={nodes} context={context} busy={false} />);
    const error = screen.getByText('Claude: server_error');
    const [before, after] = screen.getAllByRole('button', { name: /^Ran 1 command/ });
    expect(before.compareDocumentPosition(error) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(error.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(
      error.compareDocumentPosition(screen.getByText('Built on the second try.')) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});
