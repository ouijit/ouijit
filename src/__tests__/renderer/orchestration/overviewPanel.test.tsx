import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { OverviewPanel } from '../../../components/orchestration/OverviewPanel';
import { useOrchestrationStore } from '../../../stores/orchestrationStore';
import { useAppStore } from '../../../stores/appStore';
import type { OrchChat, OrchestrationSnapshot } from '../../../orchestration/types';
import { resyncFromServer } from '../../../services/serverResync';
import { busySnapshot, BUSY_PROJECTS } from '../../fixtures/orchestrationBusy';
import { listenForZoom } from '../../../components/zoom';
import type { ZoomDirection } from '../../../types';

vi.mock('../../../components/terminal/terminalReact', () => ({
  OuijitTerminal: class {},
  resolveTerminalLabel: () => '',
  refreshTerminalsGitStatus: vi.fn(),
  refreshTerminalGitStatus: vi.fn(),
  hydrateTerminalFont: vi.fn(),
}));

vi.mock('../../../components/terminal/terminalActions', () => ({
  addProjectTerminal: vi.fn(),
  reconnectOrphanedSessions: vi.fn(),
}));

const sightings = new Map<Element, IntersectionObserverCallback>();
const QuietObserver = window.IntersectionObserver;

function sight(panel: string, isIntersecting: boolean) {
  const el = document.querySelector(`[data-overview-panel="${panel}"]`) as Element;
  act(() =>
    sightings.get(el)?.([{ target: el, isIntersecting } as IntersectionObserverEntry], {} as IntersectionObserver),
  );
}

const orchestration = {
  watch: vi.fn(async (): Promise<OrchestrationSnapshot | null> => busySnapshot(Date.now())),
  renew: vi.fn(async () => true),
  unwatch: vi.fn(async () => undefined),
  taskGit: vi.fn(async () => ({
    branch: 'desktop-agent-apps-706',
    base: 'main',
    dirty: 2,
    ahead: 20,
    behind: 4,
    lastSubject: 'Fix the flaky resume test',
    lastAt: Date.now() - 3600e3,
  })),
  onPatch: vi.fn(() => () => undefined),
  onMessage: vi.fn(() => () => undefined),
};

beforeEach(() => {
  Object.assign(window.api, { orchestration });
  window.IntersectionObserver = class {
    constructor(private callback: IntersectionObserverCallback) {}
    observe(el: Element) {
      sightings.set(el, this.callback);
    }
    disconnect() {}
  } as unknown as typeof IntersectionObserver;
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1400);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(900);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  useAppStore.setState({ projects: BUSY_PROJECTS });
  useOrchestrationStore.setState({ snapshot: null, server: 'waiting', packets: [], views: {} });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  window.IntersectionObserver = QuietObserver;
  sightings.clear();
});

function mount(...panels: string[]) {
  render(
    <>
      {panels.map((id) => (
        <div key={id} style={{ height: 900 }}>
          <OverviewPanel panelId={id} />
        </div>
      ))}
    </>,
  );
  for (const id of panels) sight(id, true);
}

async function showing(...panels: string[]) {
  mount(...panels);
  await waitFor(() => expect(useOrchestrationStore.getState().snapshot).not.toBeNull());
}

const panel = (id: string) => within(document.querySelector(`[data-overview-panel="${id}"]`) as HTMLElement);
const mark = (id: string, name: string) => panel(id).getAllByRole('button', { name: new RegExp(`^${name},`) })[0];

describe('the Overview panel', () => {
  test('draws every chat, task and automation from the snapshot, and two panels fold separately', async () => {
    await showing('left', 'right');
    for (const id of ['left', 'right']) {
      for (const name of [
        'Overview',
        'Amulet',
        'Nightly gate',
        'Desktop agent apps',
        'A user profile replaces the base profile',
      ])
        expect(mark(id, name)).toBeTruthy();
    }
    expect(mark('left', 'Amulet').getAttribute('aria-label')).not.toMatch(/folded in/);
    expect(mark('left', 'Check nono release notes').querySelector('.background-dots')?.classList).toContain('flex-col');
    expect(mark('left', 'Overview').querySelector('.background-dots')).toBeNull();

    fireEvent.click(mark('left', 'Amulet'));
    await waitFor(() => expect(mark('left', 'Amulet').getAttribute('aria-label')).toMatch(/folded in/));
    expect(mark('left', 'Amulet').getAttribute('aria-label')).toMatch(/\d+ working, 1 needs you, \d+ failing/);
    expect(panel('left').queryByRole('button', { name: /^Desktop agent apps,/ })).toBeNull();
    expect(mark('right', 'Amulet').getAttribute('aria-label')).not.toMatch(/folded in/);
    expect(mark('right', 'Desktop agent apps')).toBeTruthy();

    fireEvent.click(mark('left', 'Amulet'));
    await waitFor(() => expect(mark('left', 'Desktop agent apps')).toBeTruthy());
  });

  test('marks move with the drawn view as it scrolls, and none drops out', async () => {
    await showing('scrub');
    const scroller = document.querySelector('[data-overview-panel="scrub"] .overflow-auto') as HTMLElement;
    const at = () =>
      new Map(
        [...scroller.querySelectorAll<HTMLElement>('[data-node]')].map((m) => {
          const [x, y] = m.style.transform.match(/-?[\d.]+/g)!.map(Number);
          return [m.dataset.node, { x, y }];
        }),
      );
    await waitFor(() => expect(at().size).toBeGreaterThan(20));
    const before = at();
    const first = [...before.keys()][0];

    for (const top of [700, 2200, 300]) {
      scroller.scrollTop = top;
      fireEvent.scroll(scroller);
      await waitFor(() => expect(at().get(first)?.y).toBeCloseTo((before.get(first)?.y ?? 0) - top));
      const now = at();
      expect([...now.keys()]).toEqual([...before.keys()]);
      for (const [id, p] of before) {
        expect(now.get(id)?.x).toBeCloseTo(p.x);
        expect(now.get(id)?.y).toBeCloseTo(p.y - top);
      }
    }
  });

  test("zooms on its own around the pointer, by pinch or a modifier with the wheel and by the zoom keys while it has focus, leaving the window's zoom alone", async () => {
    let zoomKey: (direction: ZoomDirection, windowLevel: number) => void = () => {};
    vi.mocked(window.api.onZoom).mockImplementation((callback) => {
      zoomKey = callback;
      return () => {};
    });
    const stop = listenForZoom();
    await showing('zoom');
    const scroller = document.querySelector('[data-overview-panel="zoom"] .overflow-auto') as HTMLElement;
    const zoom = () => useOrchestrationStore.getState().views.zoom?.zoom ?? 1;
    const marks = () =>
      [...scroller.querySelectorAll<HTMLElement>('[data-node]')].map((m) =>
        m.style.transform.match(/-?[\d.]+/g)!.map(Number),
      );
    await waitFor(() => expect(marks().length).toBeGreaterThan(20));

    fireEvent.wheel(scroller, { deltaY: -25, clientX: 200, clientY: 300 });
    expect(zoom()).toBe(1);

    const before = marks();
    fireEvent.wheel(scroller, { deltaY: -25, clientX: 200, clientY: 300, ctrlKey: true });
    const z = zoom();
    expect(z).toBeCloseTo(Math.exp(0.25));
    await waitFor(() =>
      marks().forEach(([x, y, scale], i) => {
        expect(scale).toBeCloseTo(before[i][2] * z);
        expect(x + 8 - 200).toBeCloseTo((before[i][0] + 8 - 200) * z, 1);
        expect(y + 8 - 300).toBeCloseTo((before[i][1] + 8 - 300) * z, 1);
      }),
    );

    scroller.focus();
    act(() => zoomKey('in', 0));
    expect(zoom()).toBeCloseTo(z * 1.2);
    act(() => zoomKey('reset', 0));
    expect(zoom()).toBe(1);
    expect(window.api.zoomWindow).not.toHaveBeenCalled();

    scroller.blur();
    act(() => zoomKey('in', 0));
    expect(zoom()).toBe(1);
    expect(window.api.zoomWindow).toHaveBeenCalledWith('in');
    stop();
  });

  test("says in one line why pull requests can't be read", async () => {
    const snapshot = busySnapshot(Date.now());
    snapshot.parts[0].prTrouble = "Pull requests can't be read: the GitHub CLI isn't installed";
    orchestration.watch.mockResolvedValueOnce(snapshot);
    await showing('trouble');
    expect(
      await panel('trouble').findByText("Pull requests can't be read: the GitHub CLI isn't installed"),
    ).toBeTruthy();
  });

  test('holds a lease only while it shows, and gives it up when it is hidden', async () => {
    await showing('only');
    expect(orchestration.watch).toHaveBeenCalledWith('only');
    expect(orchestration.unwatch).not.toHaveBeenCalled();
    sight('only', false);
    expect(orchestration.unwatch).toHaveBeenCalledWith('only');
    orchestration.watch.mockClear();
    sight('only', true);
    expect(orchestration.watch).toHaveBeenCalledWith('only');
  });

  test("each kind's card waits for the pointer to rest, then offers Open", async () => {
    await showing('cards');
    const kinds: [string, RegExp][] = [
      ['Desktop agent apps', /Amulet · In progress/],
      ['A user profile replaces the base profile', /Open pull request/],
      ['Nightly gate', /Automation in Amulet/],
      ['Amulet', /Project chat in Amulet/],
      ['Overview', /Main chat/],
      ['Check nono release notes', /Subagent of Amulet/],
      ['Tasks', /6 tasks in Ouijit/],
    ];
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    for (const [name, what] of kinds) {
      fireEvent.pointerMove(mark('cards', name));
      await act(() => vi.advanceTimersByTimeAsync(100));
      expect(screen.queryByRole('dialog', { name })).toBeNull();
      await act(() => vi.advanceTimersByTimeAsync(400));
      const card = screen.getByRole('dialog', { name });
      expect(card.textContent).toMatch(what);
      expect(within(card).getByRole('button', { name: 'Open' })).toBeTruthy();
    }
    vi.useRealTimers();
    await waitFor(() => expect(orchestration.taskGit).toHaveBeenCalledWith('/mock/amulet', 706));

    fireEvent.pointerDown(mark('cards', 'Amulet'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  test('a card stays open while the pointer rests where it opened, as agents working around it move the graph, and goes once the pointer does', async () => {
    await showing('live');
    const scroller = document.querySelector('[data-overview-panel="live"] .overflow-auto') as HTMLElement;
    const centre = (name: string) => {
      const [x, y] = mark('live', name)
        .style.transform.match(/-?[\d.]+/g)!
        .map(Number);
      return { x: x + 8, y: y + 8 };
    };
    const frames = async (count: number) => {
      for (let i = 0; i < count; i++) await act(() => new Promise((done) => requestAnimationFrame(() => done(null))));
    };
    const change = async (label: string, to: Partial<OrchChat>) => {
      const snapshot = structuredClone(useOrchestrationStore.getState().snapshot!);
      Object.assign(
        snapshot.parts[0].chats.find((c) => c.label === label)!,
        to,
      );
      act(() => useOrchestrationStore.setState({ snapshot }));
      await frames(3);
    };
    const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
    const move = (x: number, y: number) => fireEvent.pointerMove(scroller, { clientX: x, clientY: y });
    const open = () => screen.queryByRole('dialog')?.getAttribute('aria-label');
    await frames(3);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    const row = { x: centre('Tasks').x + 40, y: centre('Tasks').y + 34 };
    move(row.x, row.y);
    await wait(500);
    expect(open()).toBe('Build Automations');
    const card = screen.getByRole('dialog');
    await change('Build Automations', { status: 'idle', step: null });
    for (const nudge of [1, 0, 1]) {
      move(row.x + nudge, row.y);
      expect(screen.queryByRole('dialog')).toBe(card);
      await wait(300);
      expect(screen.queryByRole('dialog')).toBe(card);
    }

    fireEvent.pointerEnter(card, { clientX: row.x, clientY: row.y });
    fireEvent.pointerLeave(card, { clientX: row.x, clientY: row.y });
    await wait(300);
    expect(screen.queryByRole('dialog')).toBe(card);

    move(row.x, row.y + 22);
    await wait(150);
    expect(open()).toBeTruthy();
    expect(open()).not.toBe('Build Automations');

    const words = { x: centre('Amulet').x + 100, y: centre('Amulet').y - 23 };
    move(words.x, words.y);
    await wait(150);
    expect(open()).toBe('Amulet');
    await change('Amulet', { step: 'Edit' });
    move(words.x + 1, words.y);
    await wait(300);
    expect(open()).toBe('Amulet');

    move(2, 2);
    await wait(300);
    expect(open()).toBeUndefined();
  });

  test("a task's card keeps its side of the node, and a pointer on it, as its git details load", async () => {
    let height = 0;
    let resized = () => {};
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(() => height);
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private callback: () => void) {}
        observe(el: Element) {
          if (el.classList.contains('overview-card')) resized = this.callback;
        }
        disconnect() {}
      },
    );
    await showing('grow');
    await act(() => new Promise((done) => requestAnimationFrame(() => done(null))));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const task = mark('grow', 'Typing latency');
    const y = Number(task.style.transform.match(/-?[\d.]+/g)![1]) + 8;
    const span = () => {
      const { top, bottom } = screen.getByRole('dialog').style;
      const from = top ? parseFloat(top) : window.innerHeight - parseFloat(bottom) - height;
      return { from, to: from + height };
    };
    const sides = new Set<string>();
    for (let room = 40; room <= 600; room += 20) {
      vi.stubGlobal('innerHeight', y + room);
      height = 200;
      fireEvent.pointerMove(task);
      await act(() => vi.advanceTimersByTimeAsync(500));
      const before = span();
      height = 279;
      act(() => resized());
      const after = span();
      expect(after.from).toBeLessThanOrEqual(before.from);
      expect(after.to).toBeGreaterThanOrEqual(before.to);
      expect([after.from === before.from, after.to === before.to]).toContain(true);
      expect(after.to < y || after.from > y).toBe(true);
      sides.add(after.from > y ? 'below' : 'above');
      fireEvent.pointerDown(document.querySelector('[data-overview-panel="grow"] .overflow-auto')!);
      await act(() => vi.advanceTimersByTimeAsync(1000));
    }
    expect([...sides]).toEqual(['above', 'below']);
    vi.unstubAllGlobals();
  });

  test('with nothing to draw it says why, and goes live on its own once the background server can answer', async () => {
    orchestration.watch.mockRejectedValueOnce(new Error("No handler registered for 'orchestration:watch'"));
    mount('wait');
    await waitFor(() => expect(panel('wait').getByText('Waiting for the background server')).toBeTruthy());

    orchestration.watch.mockResolvedValueOnce(null);
    await act(() => resyncFromServer());
    expect(panel('wait').getByText(/background server has no Overview yet/)).toBeTruthy();

    await act(() => resyncFromServer());
    await waitFor(() => expect(mark('wait', 'Amulet')).toBeTruthy());
    expect(panel('wait').queryByText(/background server/)).toBeNull();
  });
});
