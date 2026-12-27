import { describe, expect, test } from 'vitest';
import { busySnapshot, BUSY_PROJECTS, MANY_PROJECTS } from './fixtures/orchestrationBusy';
import {
  buildTree,
  failing,
  hierarchy,
  resolve,
  ROW_H,
  SPREAD_MAX,
  waiting,
  type GNode,
  type Tree,
  type ViewState,
} from '../components/orchestration/graph';
import { columnWidths, FAN, layout, SQUEEZED, type Measure } from '../components/orchestration/layout';
import { along, curve } from '../components/orchestration/curve';
import { blindContext, drawFrame, groupRoute, type Colors } from '../components/orchestration/draw';
import { bracket, reach, stackMark } from '../components/orchestration/reach';
import { newMotion, step } from '../components/orchestration/motion';
import { emptyPart } from '../orchestration/patch';
import type { OrchAutomation, OrchChat, OrchPr, OrchTask, OrchestrationSnapshot } from '../orchestration/types';

const NOW = Date.UTC(2026, 11, 20, 12);
const names = (path: string) => BUSY_PROJECTS.find((p) => p.path === path)?.name ?? 'Project';
const view = (over: Partial<ViewState> = {}): ViewState => ({
  folds: {},
  spreads: [],
  ...over,
});
const tree = (snapshot: OrchestrationSnapshot, over: Partial<ViewState> = {}, room = 10_000) =>
  buildTree(snapshot, view(over), room, NOW, names);
const measure: Measure = (text) => text.length * 7;
const byLabel = (t: Tree, label: string) => [...t.nodes.values()].find((n) => n.label === label) as GNode;

describe('the Overview graph', () => {
  test('a follow joins a node to its follower, and tasks nobody follows gather loose by project', () => {
    const t = tree(busySnapshot(NOW, { followed: false }));
    expect(byLabel(t, 'Desktop agent apps').parent).toBe('c2');
    expect(byLabel(t, 'Amulet').parent).toBe('m1');
    expect(byLabel(t, 'Nightly gate').parent).toBe('c2');
    expect(byLabel(t, 'Inbox triage').parent).toBe('you');

    const loose = t.nodes.get('group:you:task:/mock/heckasick') as GNode;
    expect(loose).toMatchObject({
      loose: true,
      tray: true,
      label: 'Heckasick tasks',
      status: 'not followed by a chat',
    });
    expect(loose.inside).toHaveLength(90);
    expect(loose.parent).toBe('you');

    const L = layout(t, 1400, 900, measure);
    const a = L.spots.get('c2') as { x: number; y: number };
    const b = L.spots.get(byLabel(t, 'Desktop agent apps').id) as { x: number; y: number };
    const q = curve(a, b, 18, 18);
    expect(q.from).toBe(a.x + 18);
    expect(q.c[1]).toBe(a.y);
    expect(q.c.slice(6)).toEqual([b.x - 18, b.y]);
  });

  test('six siblings make one group on one line; spreading keeps that line, and opening a row shows its own', () => {
    const snapshot = busySnapshot(NOW);
    const condensed = tree(snapshot);
    const group = condensed.nodes.get('group:c1:task') as GNode;
    expect(group).toMatchObject({ tray: true, parent: 'c1', label: 'Tasks' });
    expect(group.inside.map((k) => k.label)).toEqual(
      expect.arrayContaining(['Build Automations', 'Orchestration view', 'Dependabot round-up']),
    );
    expect(condensed.nodes.has(byLabel(hierarchy(snapshot, NOW), 'Build Automations').id)).toBe(false);
    expect(group.inside.slice(0, 2).every((k) => k.working)).toBe(true);

    const spread = tree(snapshot, { spreads: ['group:c1:task'] });
    const open = spread.nodes.get('group:c1:task') as GNode;
    expect(open.tray).toBe(false);
    expect(open.children).toHaveLength(6);
    expect(open.children.every((k) => k.parent === open.id)).toBe(true);
    const build = byLabel(spread, 'Build Automations');
    expect(build.folded).toBe(2);
    expect(spread.nodes.has('pr:/mock/ouijit#pr1001')).toBe(false);

    const opened = tree(snapshot, { spreads: ['group:c1:task'], folds: { [build.id]: false } });
    const row = byLabel(opened, 'Build Automations');
    expect(row.parent).toBe('group:c1:task');
    expect(row.children.map((k) => k.kind).sort()).toEqual(['pr', 'sub']);
    expect(opened.nodes.get('group:c1:task')?.children).toHaveLength(6);
  });

  test('six or more project chats gather into Projects as tasks do: under the chat that follows them, or on their own', () => {
    for (const [projects, parent, id] of [
      ['followed', 'm1', 'group:m1:project'],
      ['loose', 'you', 'group:you:project'],
    ] as const) {
      const snapshot = busySnapshot(NOW, { projects });
      const t = tree(snapshot);
      const group = t.nodes.get(id) as GNode;
      expect(group).toMatchObject({ kind: 'group', as: 'project', label: 'Projects', parent, tray: true });
      expect(group.loose).toBe(parent === 'you');
      expect(group.status).toBe(parent === 'you' ? 'not followed by a chat' : '');
      expect(group.inside.map((k) => k.label)).toEqual(expect.arrayContaining(MANY_PROJECTS.map((p) => p.name)));
      expect(group.inside[0].label).toBe('Data pipeline');
      for (const p of MANY_PROJECTS) expect(t.nodes.has(byLabel(hierarchy(snapshot, NOW), p.name).id)).toBe(false);

      const spread = tree(snapshot, { spreads: [id] });
      const open = spread.nodes.get(id) as GNode;
      expect(open.children).toHaveLength(SPREAD_MAX);
      expect(open.status).toMatch(/showing 12 · /);
      const row = open.children.find((k) => k.inside.length || k.children.length) as GNode;
      const opened = tree(snapshot, { spreads: [id], folds: { [row.id]: false } });
      expect(opened.nodes.get(row.id)?.parent).toBe(id);
      expect(opened.nodes.get(row.id)?.children.length).toBeGreaterThan(0);
    }
  });

  test("project chats at the top level gather whatever they hold and whichever projects they are in, and a row's own automation brackets down from its left", () => {
    const part = emptyPart('local', 'This Mac');
    const chat = (id: string, role: OrchChat['role'], projectPath: string | null, working = false): OrchChat => ({
      id,
      kind: 'chat',
      role,
      label: id,
      projectPath,
      taskNumber: null,
      automation: null,
      agent: 'claude',
      mode: null,
      sandboxed: false,
      status: working ? 'working' : 'idle',
      step: null,
      subagents: [],
      background: [],
      context: null,
      activeAt: null,
    });
    const task = (chatId: string, projectPath: string, number: number) => {
      part.tasks.push({
        key: `${projectPath}#${number}`,
        projectPath,
        number,
        name: `Task ${number}`,
        status: 'in_progress',
        branch: null,
        mergeTarget: null,
        parentNumber: null,
        pr: null,
        issue: null,
      });
      part.follows.push({ chat: chatId, subject: `${projectPath}#${number}` });
    };
    const automation = (chatId: string, projectPath: string, id: string) => {
      part.automations.push({
        key: `automation:${id}`,
        id,
        name: id,
        projectPath,
        folder: `/automations/${id}`,
        state: 'active',
        next: NOW + 3600e3,
        last: null,
        needsYou: false,
        failing: false,
        triggers: [],
        lastSummary: null,
        agent: 'claude',
      });
      part.follows.push({ chat: chatId, subject: `automation:${id}` });
    };
    for (let i = 0; i < 4; i++) part.chats.push(chat(`standalone${i}`, 'home', null));
    for (let i = 0; i < 8; i++) part.chats.push(chat(`idle${i}`, 'card', `/mock/p${i}`));
    part.chats.push(chat('busy', 'card', '/mock/busy', true));
    task('idle0', '/mock/p0', 1);
    automation('idle1', '/mock/p1', 'nightly');
    automation('idle2', '/mock/p2', 'triage');
    task('idle2', '/mock/p2', 2);
    for (let n = 10; n < 17; n++) task('busy', '/mock/busy', n);

    const t = tree({ parts: [part] });
    expect(t.root.children.map((k) => k.id)).toEqual([
      'standalone0',
      'standalone1',
      'standalone2',
      'standalone3',
      'group:you:project',
    ]);
    const group = t.nodes.get('group:you:project') as GNode;
    expect(group.inside.map((k) => k.id)).toEqual(['busy', ...[0, 1, 2, 3, 4, 5, 6, 7].map((i) => `idle${i}`)]);
    expect(
      group.items
        .filter((k) => k.kind !== 'project')
        .map((k) => k.kind)
        .sort(),
    ).toEqual(expect.arrayContaining(['auto', 'auto', 'task']));

    const spread = tree({ parts: [part] }, { spreads: ['group:you:project'], folds: { idle1: false } });
    const spots = layout(spread, 900, 700, measure).spots;
    const row = spots.get('idle1') as { x: number; y: number };
    const own = spots.get('auto:automation:nightly') as { x: number; y: number };
    expect(spread.nodes.get('auto:automation:nightly')?.parent).toBe('idle1');
    expect(own.x).toBe(row.x);
    expect(own.y).toBeGreaterThan(row.y);
    const bracket = curve(row, own, 13, 13);
    expect(bracket.from).toBeNull();
    expect(Math.max(bracket.c[0], bracket.c[6])).toBeLessThan(row.x);
  });

  test('condensing folds quiet things first, against the panel height, and never what needs you or fails', () => {
    const snapshot = busySnapshot(NOW);
    const loud = (n: GNode) => [n, ...n.all].some((g) => g.needs || g.failing);
    const rooms = [10_000, 1200, 900, 400];
    const hidden: number[] = [];
    for (const room of rooms) {
      const t = tree(snapshot, {}, room);
      hidden.push(t.total - [...t.nodes.values()].filter((n) => n.kind !== 'you' && n.kind !== 'group').length);
      const shown = [...t.nodes.values()].filter((n) => n.kind === 'task' || n.kind === 'project');
      for (const n of shown) if (n.folded && loud(n)) throw new Error(`${n.label} folded though it is loud`);
      const quietOpen = shown.some((n) => n.kind === 'task' && !n.folded && n.all.length && !n.working && !loud(n));
      const busyFolded = shown.some((n) => n.kind === 'task' && n.folded && n.working);
      expect(quietOpen && busyFolded).toBe(false);
      expect(byLabel(t, 'User profile replaces the base').folded).toBe(0);
    }
    expect(hidden).toEqual([...hidden].sort((a, b) => a - b));
    expect(hidden[0]).toBeLessThan(hidden[3]);

    const chosen = tree(snapshot, { folds: { c2: true } }, 10_000);
    expect(byLabel(chosen, 'Amulet').folded).toBeGreaterThan(0);
    expect(byLabel(chosen, 'Amulet').items.some((g) => g.needs)).toBe(true);
  });

  test('columns go by depth: an unfollowed project chat starts the first, and moves right once a main chat follows it', () => {
    const project = '/mock/depth';
    const part = emptyPart('local', 'This Mac');
    const chat = (id: string, role: OrchChat['role'], projectPath: string | null): OrchChat => ({
      id,
      kind: 'chat',
      role,
      label: id,
      projectPath,
      taskNumber: null,
      automation: null,
      agent: 'claude',
      mode: null,
      sandboxed: false,
      status: 'idle',
      step: null,
      subagents: [],
      background: [],
      context: null,
      activeAt: null,
    });
    part.chats = [chat('main', 'home', null), chat('board', 'card', project)];
    part.tasks = [1, 2].map((number) => ({
      key: `${project}#${number}`,
      projectPath: project,
      number,
      name: `Task ${number}`,
      status: 'in_progress',
      branch: null,
      mergeTarget: null,
      parentNumber: null,
      pr: null,
      issue: null,
    }));
    part.follows = [1, 2].map((n) => ({ chat: 'board', subject: `${project}#${n}` }));
    const columns = () => {
      const t = hierarchy({ parts: [part] }, NOW);
      const L = layout(t, 1400, 900, measure);
      return ['main', 'board', `task:${project}#1`, `task:${project}#2`].map((id) => L.col.get(id));
    };

    expect(columns()).toEqual([1, 1, 2, 2]);
    part.follows.push({ chat: 'main', subject: 'board' });
    expect(columns()).toEqual([1, 2, 3, 3]);
  });

  test('a line reaching past the next column runs level along its own row, which nothing in between takes', () => {
    const project = '/mock/long';
    const part = emptyPart('local', 'This Mac');
    const main = (id: string): OrchChat => ({
      id,
      kind: 'chat',
      role: 'home',
      label: id,
      projectPath: null,
      taskNumber: null,
      automation: null,
      agent: 'claude',
      mode: null,
      sandboxed: false,
      status: 'idle',
      step: null,
      subagents: [],
      background: [],
      context: null,
      activeAt: null,
    });
    const task = (number: number, pr: number | null): OrchTask => ({
      key: `${project}#${number}`,
      projectPath: project,
      number,
      name: `Task ${number}`,
      status: 'in_progress',
      branch: null,
      mergeTarget: null,
      parentNumber: null,
      pr,
      issue: null,
    });
    part.chats = [
      { ...main('first'), role: 'card', projectPath: project, taskNumber: 10 },
      { ...main('later'), role: 'card', projectPath: project, taskNumber: 11 },
    ];
    part.tasks = [task(1, 9), task(2, null), task(3, null), task(4, 9), task(5, null), task(10, null), task(11, null)];
    part.prs = [
      {
        key: `${project}#pr9`,
        projectPath: project,
        number: 9,
        title: 'Shared',
        state: 'open',
        isDraft: false,
        head: 'shared',
        base: 'main',
        additions: 1,
        deletions: 1,
        files: 1,
        checks: 'none',
        review: null,
        url: '',
      },
    ];
    // Nobody follows task 4 and only tasks follow its siblings, so it starts the first column and its line to the
    // pull request crosses the second.
    part.follows = [
      ...[1, 2, 3].map((n) => ({ chat: 'first', subject: `${project}#${n}` })),
      { chat: 'later', subject: `${project}#5` },
    ];
    const t = hierarchy({ parts: [part] }, NOW);
    const L = layout(t, 1400, 900, measure);
    const pr = t.nodes.get(`pr:${project}#pr9`) as GNode;
    const loose = `task:${project}#4`;
    expect(pr.also).toEqual([loose]);
    expect([L.col.get(loose), L.col.get(pr.id)]).toEqual([1, 3]);

    const p = L.spots.get(pr.id) as { x: number; y: number };
    const middle = [...L.col].filter(([, c]) => c === 2).map(([id]) => L.spots.get(id) as { x: number; y: number });
    expect(middle).toHaveLength(4);
    for (const m of middle) expect(Math.abs(m.y - p.y)).toBeGreaterThanOrEqual(ROW_H);

    const q = curve(L.spots.get(loose) as { x: number; y: number }, p, 18, 18, L.columns);
    expect(q.to).toBe(p.x - 18);
    for (let u = 0; u <= 1; u += 0.01) {
      const [x, y] = along(q, u);
      if (x >= L.columns[2] - 18) expect(y).toBeCloseTo(p.y);
    }
  });

  test('pull requests and subagents sit right of their owner; a narrow panel scrolls', () => {
    const t = tree(busySnapshot(NOW));
    const L = layout(t, 1400, 900, measure);
    const col = (label: string) => L.col.get(byLabel(t, label).id);
    expect([
      col('Overview'),
      col('Morning brief'),
      col('Amulet'),
      col('Nightly gate'),
      col('User profile replaces the base'),
    ]).toEqual([1, 1, 2, 2, 3]);
    const pr = byLabel(t, 'A user profile replaces the base profile');
    expect(L.col.get(pr.id)).toBe(4);
    expect(L.spots.get(pr.id)?.y).toBe(L.spots.get(pr.parent as string)?.y);
    const sub = byLabel(t, 'Check nono release notes');
    expect(sub.parent).toBe('c2');
    expect(L.col.get(sub.id)).toBe(3);

    const narrow = layout(t, 320, 600, measure);
    expect(narrow.width).toBeGreaterThan(320);
    for (let c = 1; c < narrow.maxDepth; c++) {
      expect(narrow.columns[c + 1] - narrow.columns[c]).toBeGreaterThanOrEqual(SQUEEZED.column);
    }
  });

  test('a folded node counts what it holds in one row of ticks after its name, waiting then failing then working then idle, then the total', () => {
    const t = tree(busySnapshot(NOW), { folds: { c2: true } });
    const L = layout(t, 1400, 900, measure);
    const amulet = byLabel(t, 'Amulet');
    const colors: Colors = {
      ground: '#000',
      edge: 'edge',
      text: 'text',
      text2: 'text2',
      text3: 'text3',
      thinking: 'thinking',
      unread: 'unread',
      error: 'error',
      font: 'sans-serif',
    };
    const p = L.spots.get(amulet.id) as { x: number; y: number };
    const drawn: { x: number; y: number; w: number; h: number; ink: string }[] = [];
    const texts: { text: string; x: number; y: number }[] = [];
    const ctx = blindContext();
    Object.assign(ctx, {
      roundRect(x: number, y: number, w: number, h: number) {
        drawn.push({ x, y, w, h, ink: String(ctx.fillStyle) });
      },
      fillText(text: string, x: number, y: number) {
        texts.push({ text, x, y });
      },
    });
    drawFrame(
      {
        ctx,
        tree: t,
        layout: L,
        place: L.spots,
        colors,
        t: 0,
        now: NOW,
        view: { x: 0, y: 0, w: L.width, h: L.height },
        packets: [],
        still: true,
        mouse: null,
        unreachable: new Set(),
      },
      null,
      null,
      true,
    );

    const ticks = drawn.filter((r) => r.w === 2.5 && r.h === 8 && Math.abs(r.y + 4 - (p.y - 8 + 0.5)) < 1);
    const inks = ticks.map((r) => r.ink);
    const of = (fn: (g: GNode) => boolean) => amulet.items.filter(fn).length;
    const waiting = of((g) => g.needs);
    const failing = of((g) => g.failing && !g.needs);
    const working = of((g) => g.working && !g.needs && g.kind !== 'pr');
    const idle = amulet.items.length - waiting - failing - working;
    expect(amulet.items.length).toBeLessThanOrEqual(24);
    expect(inks).toEqual([
      ...Array<string>(waiting).fill('unread'),
      ...Array<string>(failing).fill('error'),
      ...Array<string>(working).fill('thinking'),
      ...Array<string>(idle).fill('text3'),
    ]);
    expect(waiting).toBeGreaterThan(0);
    const total = texts.find((x) => x.text === String(amulet.items.length) && x.x > ticks[ticks.length - 1].x);
    expect(total).toBeTruthy();
    expect(texts.some((x) => /^\+\d/.test(x.text))).toBe(false);
  });

  test("a stack's bracket crosses no subagent's line: a pull request built on one above goes first among its siblings", () => {
    const project = '/mock/bracket';
    const part = emptyPart('local', 'This Mac');
    const task = (number: number, pr: number): OrchTask => ({
      key: `${project}#${number}`,
      projectPath: project,
      number,
      name: `Task ${number}`,
      status: 'in_progress',
      branch: null,
      mergeTarget: null,
      parentNumber: null,
      pr,
      issue: null,
    });
    const pr = (number: number, head: string, base: string): OrchPr => ({
      key: `${project}#pr${number}`,
      projectPath: project,
      number,
      title: `PR ${number}`,
      state: 'open',
      isDraft: false,
      head,
      base,
      additions: 1,
      deletions: 1,
      files: 1,
      checks: 'none',
      review: null,
      url: '',
    });
    part.tasks = [task(1, 11), task(2, 12)];
    part.prs = [pr(11, 'engine', 'main'), pr(12, 'api', 'engine')];
    part.chats = [
      {
        id: 'worker',
        kind: 'chat',
        role: 'card',
        label: 'worker',
        projectPath: project,
        taskNumber: 2,
        automation: null,
        agent: 'claude',
        mode: null,
        sandboxed: false,
        status: 'working',
        step: 'Run the gate',
        subagents: [{ id: 'k1', title: 'Read the logs', agentType: null, startedAt: NOW }],
        background: [],
        context: null,
        activeAt: NOW,
      },
    ];
    const t = hierarchy({ parts: [part] }, NOW);
    const L = layout(t, 1400, 900, measure);
    const y = (id: string) => (L.spots.get(id) as { y: number }).y;
    const base = y(`pr:${project}#pr11`);
    const top = y(`pr:${project}#pr12`);
    expect(t.nodes.get(`pr:${project}#pr12`)?.stackOn).toBe(`pr:${project}#pr11`);
    const sub = [...t.nodes.values()].find((n) => n.kind === 'sub') as GNode;
    expect(sub.parent).toBe(`task:${project}#2`);
    expect(y(sub.id) > Math.min(base, top) && y(sub.id) < Math.max(base, top)).toBe(false);
  });

  test('an automation hangs off the one that called it, a task off the automation that started it, and a call back up the chain is a rail with its lane kept clear', () => {
    const part = emptyPart('local', 'This Mac');
    const auto = (id: string, calledBy: OrchAutomation['calledBy'] = null): OrchAutomation => ({
      key: `automation:${id}`,
      id,
      name: id,
      projectPath: null,
      folder: `/automations/${id}`,
      state: 'active',
      next: null,
      last: null,
      needsYou: false,
      failing: false,
      triggers: [],
      lastSummary: null,
      agent: 'claude',
      calledBy,
    });
    part.automations = [
      auto('sweep', { automation: 'automation:fix', at: 3 }),
      auto('triage', { automation: 'automation:sweep', at: 1 }),
      auto('fix', { automation: 'automation:triage', at: 2 }),
      auto('release'),
      auto('notes', { automation: 'automation:release', at: 4 }),
    ];
    part.chats = [
      {
        id: 'main',
        kind: 'chat',
        role: 'home',
        label: 'main',
        projectPath: null,
        taskNumber: null,
        automation: null,
        agent: 'claude',
        mode: null,
        sandboxed: false,
        status: 'idle',
        step: null,
        subagents: [],
        background: [],
        context: null,
        activeAt: null,
      },
    ];
    part.tasks = [
      {
        key: '/mock/app#1',
        projectPath: '/mock/app',
        number: 1,
        name: 'Export crashes',
        status: 'in_progress',
        branch: null,
        mergeTarget: null,
        parentNumber: null,
        pr: null,
        issue: null,
        byAutomation: 'automation:fix',
      },
    ];
    const t = hierarchy({ parts: [part] }, NOW);
    const id = (name: string) => `auto:automation:${name}`;
    const parentOf = (nodeId: string) => t.nodes.get(nodeId)?.parent;
    expect([id('sweep'), id('triage'), id('fix'), id('release'), 'task:/mock/app#1'].map(parentOf)).toEqual([
      'you',
      id('sweep'),
      id('triage'),
      'you',
      id('fix'),
    ]);
    expect(t.nodes.get(id('fix'))?.loops).toBe(id('sweep'));
    expect([...t.nodes.values()].filter((n) => n.loops)).toHaveLength(1);

    const L = layout(t, 1400, 900, measure);
    expect([id('sweep'), id('triage'), id('fix'), 'task:/mock/app#1'].map((c) => L.col.get(c))).toEqual([1, 2, 3, 4]);
    const chain = [id('sweep'), id('triage'), id('fix'), 'task:/mock/app#1'];
    const lane = Math.max(...chain.map((c) => (L.spots.get(c) as { y: number }).y)) + 40;
    for (const [other, p] of L.spots) {
      if (chain.includes(other)) continue;
      const top = p.y - (t.nodes.get(other)?.children.length ? 47 : 18);
      expect(top > lane + 4 || p.y + 14 < lane - 4).toBe(true);
    }
  });

  test('chats that follow each other are cut where they loop: a task goes back to the automation that started it, and what hangs off the loop stays put', () => {
    const chat = (id: string, taskNumber: number | null = null): OrchChat => ({
      id,
      kind: 'chat',
      role: 'card',
      label: id,
      projectPath: '/mock/app',
      taskNumber,
      automation: null,
      agent: 'claude',
      mode: null,
      sandboxed: false,
      status: 'idle',
      step: null,
      subagents: [],
      background: [],
      context: null,
      activeAt: null,
    });
    const task = (number: number, by = 'intake'): OrchTask => ({
      key: `/mock/app#${number}`,
      projectPath: '/mock/app',
      number,
      name: `Task ${number}`,
      status: 'in_progress',
      branch: null,
      mergeTarget: null,
      parentNumber: null,
      pr: null,
      issue: null,
      byAutomation: `automation:${by}`,
    });
    const part = emptyPart('local', 'This Mac');
    part.automations = ['intake', 'triage'].map((id) => ({
      key: `automation:${id}`,
      id,
      name: id,
      projectPath: null,
      folder: `/automations/${id}`,
      state: 'active',
      next: null,
      last: null,
      needsYou: false,
      failing: false,
      triggers: [],
      lastSummary: null,
      agent: 'claude',
      calledBy: null,
    }));
    part.chats = [
      chat('docs'),
      chat('lead'),
      chat('one', 1),
      chat('two', 2),
      chat('three', 3),
      chat('four', 4),
      chat('five', 5),
    ];
    part.tasks = [task(1), task(2), task(3), task(4, 'triage'), task(5, 'triage')];
    part.follows = [
      { chat: 'one', subject: 'docs' },
      { chat: 'one', subject: 'lead' },
      { chat: 'lead', subject: '/mock/app#1' },
      { chat: 'three', subject: '/mock/app#2' },
      { chat: 'two', subject: '/mock/app#3' },
      { chat: 'five', subject: '/mock/app#4' },
      { chat: 'four', subject: '/mock/app#5' },
      { chat: 'four', subject: 'automation:triage' },
    ];
    const t = hierarchy({ parts: [part] }, NOW);
    const parentOf = (id: string) => t.nodes.get(id)?.parent;
    expect(['lead', 'task:/mock/app#1', 'docs'].map(parentOf)).toEqual(['you', 'lead', 'task:/mock/app#1']);
    expect(['task:/mock/app#2', 'task:/mock/app#3'].map(parentOf)).toEqual([
      'auto:automation:intake',
      'task:/mock/app#2',
    ]);
    expect(['task:/mock/app#4', 'auto:automation:triage'].map(parentOf)).toEqual(['you', 'task:/mock/app#4']);
  });

  test('a node with its words above it clears the row above, even when all it holds is in its own column', () => {
    const project = '/mock/meza';
    const part = emptyPart('local', 'This Mac');
    const chat = (id: string, status: OrchChat['status']): OrchChat => ({
      id,
      kind: 'chat',
      role: 'card',
      label: id,
      projectPath: project,
      taskNumber: null,
      automation: null,
      agent: 'claude',
      mode: null,
      sandboxed: false,
      status,
      step: status === 'working' ? 'Review the open pull requests' : null,
      subagents: [],
      background: [],
      context: null,
      activeAt: NOW - 86_400_000,
    });
    part.chats = [chat('meza infra', 'idle'), chat('meza PRs', 'working')];
    part.automations = [
      {
        key: 'automation:sentinel',
        id: 'sentinel',
        name: 'PR sentinel',
        projectPath: project,
        folder: '/automations/sentinel',
        state: 'active',
        next: null,
        last: null,
        needsYou: false,
        failing: false,
        triggers: [],
        lastSummary: null,
        agent: 'claude',
      },
    ];
    part.follows = [{ chat: 'meza PRs', subject: 'automation:sentinel' }];
    const t = hierarchy({ parts: [part] }, NOW);
    const L = layout(t, 1400, 900, measure);
    const infra = L.spots.get('meza infra') as { y: number };
    const prs = L.spots.get('meza PRs') as { y: number };
    expect([L.col.get('meza infra'), L.col.get('meza PRs'), L.col.get('auto:automation:sentinel')]).toEqual([1, 1, 1]);
    // The upper row's second line ends about 18 px below its node; the lower one's name starts about 52 px above its own.
    expect(prs.y - 52).toBeGreaterThan(infra.y + 18);
  });

  test('a pull request built on another one is stacked on it', () => {
    const t = tree(busySnapshot(NOW), {
      spreads: ['group:c1:task'],
      folds: { 'task:/mock/ouijit#700': false, 'task:/mock/ouijit#701': false },
    });
    expect(byLabel(t, 'Automations').stackOn).toBe(byLabel(t, 'Run sessions in ouid, a background server').id);
    expect(byLabel(t, 'A user profile replaces the base profile').stackOn).toBe(
      byLabel(t, 'Sandbox desktop agent apps').id,
    );
    expect([...t.nodes.values()].find((n) => n.kind === 'pr' && n.label === 'Voice rooms')?.stackOn).toBeNull();
  });

  test('a packet resolves through folds and groups to the node drawn, and runs the trunk before the turn', () => {
    const snapshot = busySnapshot(NOW);
    const condensed = tree(snapshot);
    expect(resolve(condensed, 't701')?.id).toBe('group:c1:task');
    expect(resolve(condensed, '/mock/ouijit#701')?.id).toBe('group:c1:task');
    expect(resolve(condensed, 'automation:a5')?.id).toBe('auto:automation:a5');
    expect(resolve(tree(snapshot, { folds: { c2: true } }), 't706')?.id).toBe('c2');

    const a = { x: 100, y: 50 };
    const b = { x: 400, y: 250 };
    const q = curve(a, b, 18, 18);
    const trunkEnd = q.c[0];
    const early = along(q, 0.1);
    expect(early[1]).toBe(a.y);
    expect(early[0]).toBeGreaterThan(q.from as number);
    expect(early[0]).toBeLessThan(trunkEnd);
    const late = along(q, 0.9);
    expect(late[0]).toBeGreaterThan(trunkEnd);
    expect(late[1]).toBeGreaterThan(a.y);
    expect(along(q, 1)).toEqual([b.x - 18, b.y]);

    const spread = tree(snapshot, { spreads: ['group:c1:task'] });
    const L = layout(spread, 1400, 900, measure);
    const group = spread.nodes.get('group:c1:task') as GNode;
    const row = byLabel(spread, 'Orchestration view');
    const route = groupRoute({ place: L.spots }, spread.nodes.get('c1') as GNode, group, row) as [number, number][];
    const g = L.spots.get(group.id) as { x: number; y: number };
    const r = L.spots.get(row.id) as { x: number; y: number };
    expect(route[20]).toEqual([g.x - 18, g.y]);
    expect(route.slice(-2)).toEqual([
      [g.x, r.y],
      [r.x - 18, r.y],
    ]);
  });

  test('another machine joins the same columns; unreachable ones say so, and older ones ask for an update', () => {
    const local = busySnapshot(NOW).parts[0];
    const remote = {
      ...busySnapshot(NOW).parts[0],
      host: 'night-shift',
      name: 'night-shift',
      state: 'unreachable' as const,
    };
    remote.chats = remote.chats.filter((c) => c.id === 'm2').map((c) => ({ ...c, id: 'r-m2', label: 'Nightly chat' }));
    remote.tasks = [];
    remote.automations = [];
    remote.prs = [];
    remote.follows = [];
    const older = { ...remote, host: 'attic', name: 'attic', state: 'older' as const, chats: [] };
    const t = tree({ parts: [local, remote, older] });
    const nightly = byLabel(t, 'Nightly chat');
    expect(nightly).toMatchObject({ host: 'night-shift', working: false, status: 'Not reachable', parent: 'you' });
    expect(byLabel(t, 'attic')).toMatchObject({
      kind: 'machine',
      status: 'On an older Ouijit. Update it to see its work',
    });
    const L = layout(t, 1400, 900, measure);
    expect(L.col.get(nightly.id)).toBe(1);
  });

  test("words run until something is actually in their way, else to the panel's edge, whatever the column", () => {
    const nodes = new Map<string, GNode>();
    const add = (id: string, kind: GNode['kind'], parent: string | null, stackOn: string | null = null) => {
      const n = { id, kind, parent, stackOn, children: [] } as unknown as GNode;
      nodes.set(id, n);
      nodes.get(parent ?? '')?.children.push(n);
      return n;
    };
    const root = add('you', 'you', null);
    const chat = add('chat', 'main', 'you');
    const near = add('near', 'task', 'chat');
    const low = add('low', 'task', 'chat');
    add('blocker', 'task', 'you');
    add('lead', 'main', 'you');
    add('led', 'task', 'lead');
    const alone = add('alone', 'task', 'you');
    const besideWords = add('besideWords', 'task', 'you');
    const besideLine = add('besideLine', 'task', 'you');
    add('base', 'pr', 'you');
    add('stacked', 'pr', 'you', 'base');
    const besideStack = add('besideStack', 'task', 'you');
    const t = { root, nodes } as Tree;
    const place = new Map(
      Object.entries({
        chat: { x: 100, y: 100 },
        near: { x: 400, y: 100 },
        blocker: { x: 700, y: 100 },
        low: { x: 400, y: 200 },
        besideLine: { x: 100, y: 200 },
        alone: { x: 100, y: 250 },
        besideWords: { x: 100, y: 300 },
        lead: { x: 700, y: 330 },
        led: { x: 900, y: 330 },
        base: { x: 850, y: 400 },
        stacked: { x: 850, y: 500 },
        besideStack: { x: 100, y: 450 },
      }),
    );
    const EDGE = 1000;
    const leaf = (n: GNode) => {
      const p = place.get(n.id)!;
      return reach(t, place, n, p.x + 25, p.y - 16, p.y + 16, EDGE);
    };

    expect(leaf(near)).toBe(700 - 21 - 425 - 6);
    expect(leaf(alone)).toBe(EDGE - 125 - 6);
    const tray = new Map([['blocker', { height: 200 }]]);
    expect(reach(t, place, alone, 125, 234, 266, EDGE, [], tray)).toBe(700 - 21 - 125 - 6);
    expect(leaf(besideWords)).toBe(700 - 21 - 125 - 6);
    const underLine = leaf(besideLine);
    expect(underLine).toBeGreaterThan(200);
    expect(underLine).toBeLessThan(382 - 125);
    const byStack = leaf(besideStack);
    expect(byStack).toBeGreaterThan(600);
    expect(byStack).toBeLessThan(850 - 18 - 125);
    expect(reach(t, place, low, 425, 184, 216, EDGE)).toBe(EDGE - 425 - 6);
    expect(reach(t, place, chat, 87, 57, 85, EDGE)).toBe(EDGE - 87 - 6);
  });

  test("a task's stack hangs off it: its own pull request solid, the rest of the chain dashed off the nearest task, each drawn once", () => {
    const project = '/mock/stacks';
    const part = emptyPart('local', 'This Mac');
    const task = (number: number, pr: number | null): OrchTask => ({
      key: `${project}#${number}`,
      projectPath: project,
      number,
      name: `Task ${number}`,
      status: 'in_progress',
      branch: null,
      mergeTarget: null,
      parentNumber: null,
      pr,
      issue: null,
    });
    const pr = (number: number, head: string, base: string): OrchPr => ({
      key: `${project}#pr${number}`,
      projectPath: project,
      number,
      title: `PR ${number}`,
      state: 'open',
      isDraft: false,
      head,
      base,
      additions: 1,
      deletions: 1,
      files: 1,
      checks: 'none',
      review: null,
      url: '',
    });
    part.tasks = [task(1, 11), task(2, 12), task(3, 13), task(4, 21), task(5, 31), task(6, 31)];
    part.prs = [
      pr(11, 'engine', 'main'),
      pr(12, 'api', 'engine'),
      pr(13, 'ui', 'api'),
      pr(21, 'policy-engine', 'main'),
      pr(22, 'policy-api', 'policy-engine'),
      pr(23, 'policy-ui', 'policy-api'),
      pr(31, 'shared', 'main'),
    ];
    const t = hierarchy({ parts: [part] }, NOW);
    const at = (n: number) => t.nodes.get(`pr:${project}#pr${n}`) as GNode;
    const taskNode = (n: number) => `task:${project}#${n}`;
    const prs = [...t.nodes.values()].filter((n) => n.kind === 'pr');
    expect(prs).toHaveLength(7);

    const line = (n: number) => [at(n).parent, at(n).dashed ? 'dashed' : 'solid', at(n).also ?? [], at(n).stackOn];
    expect([11, 12, 13].map(line)).toEqual([
      [taskNode(1), 'solid', [], null],
      [taskNode(2), 'solid', [], at(11).id],
      [taskNode(3), 'solid', [], at(12).id],
    ]);
    expect([21, 22, 23].map(line)).toEqual([
      [taskNode(4), 'solid', [], null],
      [taskNode(4), 'dashed', [], at(21).id],
      [taskNode(4), 'dashed', [], at(22).id],
    ]);
    expect(line(31)).toEqual([taskNode(5), 'solid', [taskNode(6)], null]);
    expect(t.nodes.get(taskNode(6))?.children.some((c) => c.kind === 'pr')).toBe(false);
  });

  test('columns are as wide as their words: a short one stays narrow, too wide squeezes all, and spare room goes to cut names', () => {
    const column = (...labels: string[][]) => {
      const nodes = new Map<string, GNode>();
      const colOf = new Map<GNode, number>();
      labels.forEach((names, i) =>
        names.forEach((label) => {
          const id = `${i}:${label}`;
          const n = { id, kind: 'task', label, status: '', children: [], folded: 0 } as unknown as GNode;
          nodes.set(id, n);
          colOf.set(n, i + 1);
        }),
      );
      return (W: number) =>
        columnWidths({ nodes } as Tree, (n) => colOf.get(n) as number, labels.length, W, measure).width.slice(1);
    };
    const name = (chars: number) => 'x'.repeat(chars);

    const [short, wide, last] = column([name(2)], [name(35)], [name(1)])(1000);
    expect(short).toBe(70 + FAN + 70);
    expect(wide).toBe(280 + 3 + FAN + 70);
    expect(last).toBe(70);

    expect(column([name(60)], [name(60)], [name(60)], [name(60)])(500)).toEqual([
      SQUEEZED.column,
      SQUEEZED.column,
      SQUEEZED.column,
      SQUEEZED.last,
    ]);

    const [cut, after] = column([name(60)], [name(2)])(1400);
    expect(cut).toBe(60 * 7 + 38 + FAN + 70);
    expect(after).toBe(70);
  });

  test('a group too big to list is a live feed: who wants you, then what the working ones did last, newest first', () => {
    const snapshot = busySnapshot(NOW, { followed: false });
    const id = 'group:you:task:/mock/heckasick';
    const members = (tree(snapshot).nodes.get(id) as GNode).inside.map((m) => m.id);
    const sessions = snapshot.parts[0].chats.filter((c) => members.includes(`task:${c.projectPath}#${c.taskNumber}`));
    sessions.slice(0, 18).forEach((c, i) =>
      Object.assign(c, {
        status: i < 8 ? 'needs-you' : 'working',
        step: `Step ${i}`,
        activeAt: NOW - ((i * 7) % 10) * 1000,
      }),
    );
    const t = tree(snapshot);
    const L = layout(t, 1400, 900, measure);
    const group = t.nodes.get(id) as GNode;
    const tray = L.trays.get(group.id);
    const big = tray?.big;
    if (!tray || !big) throw new Error('expected a big tray');
    expect(group.inside.length).toBeGreaterThan(tray.cols * 12);

    const wants = group.inside.filter((m) => waiting(m) || failing(m));
    expect(big.calls).toEqual(wants.slice(0, 6));
    expect(big.calls.every(waiting)).toBe(true);
    const busy = group.inside.filter((m) => m.working && !waiting(m) && !failing(m));
    expect(busy.length).toBeGreaterThan(6);
    const newest = [...busy].sort((a, b) => (b.activeAt as number) - (a.activeAt as number));
    expect(big.feed).toEqual(newest.slice(0, 6));
    const ref = big.feed[0].ref as Extract<GNode['ref'], { kind: 'task' }>;
    const lead = ref.sessions.find((c) => c.status === 'working') as OrchChat;
    expect(big.feed[0]).toMatchObject({ status: lead.step, activeAt: lead.activeAt });
    expect(big).toMatchObject({
      waiting: group.inside.filter(waiting).length,
      failing: group.inside.filter(failing).length,
      working: busy.length,
    });
    expect(tray.height).toBe(26 + 16 + 6 * 22 + 6 + 6 * 22 + 4);

    const colors = { text: '#fff', text2: '#aaa', text3: '#666', unread: '#00f', error: '#f00' } as Colors;
    const { hits } = drawFrame(
      {
        ctx: blindContext(),
        tree: t,
        layout: L,
        place: L.spots,
        colors,
        t: 0,
        now: NOW,
        view: { x: 0, y: 0, w: L.width, h: L.height },
        packets: [],
        still: true,
        mouse: null,
        unreachable: new Set(),
      },
      null,
      L,
      false,
    );
    const rows = hits.filter((h) => !h.own && h.node && group.inside.includes(h.node));
    expect(rows.map((h) => h.node)).toEqual([...big.calls, ...big.feed]);
    expect(hits.every((h) => h.node)).toBe(true);

    const small = tree(busySnapshot(NOW));
    expect(layout(small, 1400, 900, measure).trays.get('group:c1:task')?.big).toBeNull();

    const spread = tree(snapshot, { spreads: [group.id] });
    const open = spread.nodes.get(group.id) as GNode;
    expect(open.children).toHaveLength(SPREAD_MAX);
    const rest = group.inside.filter((m) => !open.children.some((k) => k.id === m.id));
    const restBusy = rest.filter((m) => m.working).length;
    expect(open.status).toBe(
      `not followed by a chat · showing ${SPREAD_MAX} · ${restBusy} more working · ${rest.length - restBusy} idle`,
    );
    expect(rest.every((m) => resolve(spread, m.id) === open)).toBe(true);
  });

  test('a quiet group still shows names: listed whole while they fit, else idle rows fill the feed under its bar', () => {
    const project = '/mock/quiet';
    const part = emptyPart('local', 'This Mac');
    const idle = (taskNumber: number, ago: number): OrchChat => ({
      id: `chat-${taskNumber}`,
      kind: 'chat',
      role: 'card',
      label: `Task ${taskNumber}`,
      projectPath: project,
      taskNumber,
      automation: null,
      agent: 'claude',
      mode: null,
      sandboxed: false,
      status: 'idle',
      step: null,
      subagents: [],
      background: [],
      context: null,
      activeAt: NOW - ago,
    });
    const quietGroup = (count: number, withAgent: number) => {
      part.tasks = Array.from({ length: count }, (_, i) => ({
        key: `${project}#${i + 1}`,
        projectPath: project,
        number: i + 1,
        name: `Task ${i + 1}`,
        status: 'in_progress' as const,
        branch: null,
        mergeTarget: null,
        parentNumber: null,
        pr: null,
        issue: null,
      }));
      part.chats = Array.from({ length: withAgent }, (_, i) => idle(i + 1, (withAgent - i) * 60e3));
      return tree({ parts: [part] });
    };
    const id = `group:you:task:${project}`;

    const eight = quietGroup(8, 5);
    const narrow = layout(eight, 360, 700, measure).trays.get(id);
    expect(narrow?.cols).toBe(1);
    expect(narrow?.big).toBeNull();

    const many = quietGroup(40, 5);
    const L = layout(many, 360, 700, measure);
    const tray = L.trays.get(id);
    const big = tray?.big;
    if (!tray || !big) throw new Error('expected a big tray');
    expect(big.calls).toEqual([]);
    expect(big.feed).toEqual([]);
    expect(big.quiet.map((m) => m.label)).toEqual([
      'Task 5',
      'Task 4',
      'Task 3',
      'Task 2',
      'Task 1',
      ...big.quiet.slice(5).map((m) => m.label),
    ]);
    expect(big.quiet).toHaveLength(12);
    expect(big.quiet.slice(5).every((m) => m.status === 'no agent open')).toBe(true);
    expect(tray.height).toBe(26 + 16 + 12 * 22 + 4);

    const bars: number[] = [];
    const ctx = blindContext();
    Object.assign(ctx, { roundRect: (_x: number, y: number) => bars.push(y) });
    const colors = { text: '#fff', text2: '#aaa', text3: '#666', unread: '#00f', error: '#f00' } as Colors;
    const { hits } = drawFrame(
      {
        ctx,
        tree: many,
        layout: L,
        place: L.spots,
        colors,
        t: 0,
        now: NOW,
        view: { x: 0, y: 0, w: L.width, h: L.height },
        packets: [],
        still: true,
        mouse: null,
        unreachable: new Set(),
      },
      null,
      L,
      false,
    );
    const group = many.nodes.get(id) as GNode;
    expect(hits.filter((h) => !h.own && h.node && group.inside.includes(h.node)).map((h) => h.node)).toEqual(big.quiet);
    expect(bars).toContain((L.spots.get(id)?.y ?? 0) + 30);
  });

  test('folding and unfolding a task glides its lines with their nodes, each keeping its shape from the first frame to the last', () => {
    const part = emptyPart('local', 'This Mac');
    const chat = (id: string, label: string, projectPath: string | null, taskNumber: number | null = null) =>
      part.chats.push({
        id,
        kind: 'chat',
        role: id === 'm1' ? 'home' : 'card',
        label,
        projectPath,
        taskNumber,
        automation: null,
        agent: 'claude',
        mode: null,
        sandboxed: false,
        status: 'idle',
        step: null,
        subagents: [],
        background: [],
        context: null,
        activeAt: NOW - 3_600_000,
      });
    chat('m1', 'Overview', null);
    chat('meza', 'Meza', '/meza');
    chat('c1', 'Ouijit', '/p');
    chat('amulet', 'Amulet', '/amulet');
    ['ouid server', 'Build Automations', 'Ouijit Wrapped', 'Live orchestration view', 'ouid acceptance suite'].forEach(
      (name, i) => {
        const n = i + 1;
        part.tasks.push({
          key: `/p#${n}`,
          projectPath: '/p',
          number: n,
          name,
          status: 'in_progress',
          branch: `b${n}`,
          mergeTarget: null,
          parentNumber: null,
          pr: n === 2 ? 686 : null,
          issue: null,
        });
        chat(`t${n}`, name, '/p', n);
        part.follows.push({ chat: 'c1', subject: `/p#${n}` });
      },
    );
    part.prs.push({
      key: '/p#pr686',
      projectPath: '/p',
      number: 686,
      title: 'Automations',
      state: 'open',
      isDraft: true,
      head: 'b2',
      base: 'main',
      additions: 15_759,
      deletions: 700,
    } as OrchPr);
    const snapshot: OrchestrationSnapshot = { parts: [part] };
    const shapes = (t: Tree, L: ReturnType<typeof layout>, place: ReadonlyMap<string, { x: number; y: number }>) =>
      new Map(
        [...t.nodes.values()].flatMap((n) => {
          const parent = n.parent ? t.nodes.get(n.parent) : undefined;
          const a = parent && parent.kind !== 'you' && parent.kind !== 'group' ? place.get(parent.id) : undefined;
          const b = place.get(n.id);
          return a && b ? [[n.id, curve(a, b, 0, 0, L.columns).to != null] as const] : [];
        }),
      );

    const open = tree(snapshot, { folds: { 'task:/p#2': false } });
    const folded = tree(snapshot, { folds: { 'task:/p#2': true } });
    const motion = newMotion();
    for (const [from, to] of [
      [open, folded],
      [folded, open],
    ]) {
      const before = layout(from, 1130, 816, measure);
      const after = layout(to, 1130, 816, measure);
      expect(after.columns).not.toEqual(before.columns);
      while (step(motion, from, before).moving);
      const first = shapes(from, before, before.spots);
      const last = shapes(to, after, after.spots);
      let frames = 0;
      for (let moving = true; moving; frames++) {
        const frame = step(motion, to, after);
        moving = frame.moving;
        for (const [id, far] of shapes(to, frame.layout, motion.place))
          if (first.get(id) === last.get(id) && last.has(id)) expect([id, far]).toEqual([id, last.get(id)]);
      }
      expect(frames).toBeGreaterThan(10);
    }
  });

  test('a stack spread across a group reads as one block, head on top, each bracket spanning only its own two rows, and every row hovers along all its words', () => {
    const project = '/mock/ouijit';
    const STEP = 'cd /Users/me/worktrees/T-696 && sed -n 1,80p';
    const part = emptyPart('local', 'This Mac');
    const chat = (id: string, taskNumber: number | null, working = false): OrchChat => ({
      id,
      kind: 'chat',
      role: 'card',
      label: id,
      projectPath: project,
      taskNumber,
      automation: null,
      agent: 'claude',
      mode: null,
      sandboxed: false,
      status: working ? 'working' : 'idle',
      step: working ? STEP : null,
      subagents: [],
      background: [],
      context: null,
      activeAt: NOW,
    });
    const head = (n: number) => `b${n}`;
    const stack: [number, number, number | null][] = [
      [660, 367, null],
      [686, 391, 660],
      [694, 392, 686],
      [695, 394, 694],
    ];
    part.chats.push(chat('lead', null));
    [660, 686, 693, 694, 695, 696, 697].forEach((n) => {
      const pr = stack.find(([task]) => task === n);
      part.tasks.push({
        key: `${project}#${n}`,
        projectPath: project,
        number: n,
        name: `Task ${n}`,
        status: 'in_progress',
        branch: head(n),
        mergeTarget: null,
        parentNumber: null,
        pr: pr ? pr[1] : null,
        issue: null,
      });
      part.chats.push(chat(`chat${n}`, n, [694, 696, 697].includes(n)));
      part.follows.push({ chat: 'lead', subject: `${project}#${n}` });
    });
    for (const [task, number, on] of stack)
      part.prs.push({
        key: `${project}#pr${number}`,
        projectPath: project,
        number,
        title: `PR ${number}`,
        state: 'open',
        isDraft: false,
        head: head(task),
        base: on ? head(on) : 'main',
        additions: 1,
        deletions: 1,
      } as OrchPr);
    const snapshot: OrchestrationSnapshot = { parts: [part] };
    const group = [
      ...tree(snapshot, {
        folds: Object.fromEntries(part.tasks.map((task) => [`task:${task.key}`, false])),
      }).nodes.values(),
    ].find((n) => n.kind === 'group') as GNode;
    const folds = Object.fromEntries(part.tasks.map((task) => [`task:${task.key}`, false]));
    const t = tree(snapshot, { spreads: [group.id], folds });
    const L = layout(t, 1400, 900, measure);
    const y = (id: string) => L.spots.get(id)?.y as number;
    const rows = (t.nodes.get(group.id) as GNode).children;
    expect(rows).toHaveLength(7);

    const stackRows = [695, 694, 686, 660].map((n) => y(`task:${project}#${n}`));
    expect([...stackRows].sort((a, b) => a - b)).toEqual(stackRows);
    for (const n of t.nodes.values()) {
      if (!n.stackOn) continue;
      const [top, bottom] = [y(n.id), y(n.stackOn)].sort((a, b) => a - b);
      expect(rows.filter((r) => y(r.id) > top + 1 && y(r.id) < bottom - 1).map((r) => r.label)).toEqual([]);
    }

    const rails: number[] = [];
    const steps: { x: number; y: number; end: number }[] = [];
    const ctx = blindContext();
    Object.assign(ctx, {
      fillRect: (_x: number, top: number, _w: number, h: number) => rails.push(top + h),
      fillText: (text: string, x: number, y: number) => {
        if (text === STEP) steps.push({ x, y, end: x + ctx.measureText(text).width });
      },
    });
    const { hits } = drawFrame(
      {
        ctx,
        tree: t,
        layout: L,
        place: L.spots,
        colors: {} as Colors,
        t: 0,
        now: NOW,
        view: { x: 0, y: 0, w: L.width, h: L.height },
        packets: [],
        still: true,
        mouse: null,
        unreachable: new Set(),
      },
      null,
      L,
      false,
    );
    expect(rails).toContain(Math.max(...rows.map((r) => y(r.id))) + 16);
    expect(steps).toHaveLength(3);
    for (const { y: sy, end } of steps)
      expect(hits.some((h) => h.own && h.x + h.w >= end && h.y <= sy && h.y + h.h >= sy)).toBe(true);
  });

  test("a task's subagents sit inside their group beside it, and a stack around it stays one block whose brackets cross nothing", () => {
    const project = '/mock/ouijit';
    const part = emptyPart('local', 'This Mac');
    const subagents: Record<number, number> = { 696: 10, 697: 3 };
    const chat = (id: string, taskNumber: number | null): OrchChat => ({
      id,
      kind: 'chat',
      role: 'card',
      label: id,
      projectPath: project,
      taskNumber,
      automation: null,
      agent: 'claude',
      mode: null,
      sandboxed: false,
      status: taskNumber && subagents[taskNumber] ? 'working' : 'idle',
      step: null,
      subagents: Array.from({ length: (taskNumber && subagents[taskNumber]) || 0 }, (_, i) => ({
        id: `k${taskNumber}-${i}`,
        title: `Slice ${i}`,
        agentType: 'general-purpose',
        startedAt: NOW,
      })),
      background: [],
      context: null,
      activeAt: NOW,
    });
    const stack: [string, number, string, number | null][] = [
      ['b660', 367, 'main', 660],
      ['b686', 391, 'b660', 686],
      ['b694', 392, 'b686', 694],
      ['b695', 394, 'b694', 695],
      ['b696', 395, 'b695', 696],
      ['nightly', 393, 'b660', null],
    ];
    part.chats.push(chat('lead', null));
    for (const n of [660, 686, 693, 694, 695, 696, 697]) {
      part.tasks.push({
        key: `${project}#${n}`,
        projectPath: project,
        number: n,
        name: `Task ${n}`,
        status: 'in_progress',
        branch: `b${n}`,
        mergeTarget: null,
        parentNumber: null,
        pr: stack.find(([, , , task]) => task === n)?.[1] ?? null,
        issue: null,
      });
      part.chats.push(chat(`chat${n}`, n));
      part.follows.push({ chat: 'lead', subject: `${project}#${n}` });
    }
    for (const [head, number, base] of stack)
      part.prs.push({
        key: `${project}#pr${number}`,
        projectPath: project,
        number,
        title: `PR ${number}`,
        state: 'open',
        isDraft: false,
        head,
        base,
        additions: 1,
        deletions: 1,
      } as OrchPr);
    const snapshot: OrchestrationSnapshot = { parts: [part] };
    const folds = Object.fromEntries(part.tasks.map((task) => [`task:${task.key}`, false]));
    const groupsOf = (v: Partial<ViewState>) =>
      [...tree(snapshot, { folds, ...v }).nodes.values()].filter((n) => n.kind === 'group').map((n) => n.id);
    const spreads = groupsOf({ spreads: groupsOf({}) });
    const t = tree(snapshot, { folds, spreads });
    const L = layout(t, 1130, 816, measure);
    const y = (id: string) => L.spots.get(id)?.y as number;
    const task = (n: number) => `task:${project}#${n}`;

    const group = [...t.nodes.values()].find((n) => n.kind === 'group' && n.parent === task(696)) as GNode;
    const rows = group.children.map((k) => y(k.id));
    expect(rows).toHaveLength(10);
    expect(rows).toEqual([...rows].sort((a, b) => a - b));
    expect(Math.min(...rows)).toBeGreaterThan(y(group.id));
    expect(Math.max(...rows) - Math.min(...rows)).toBe(9 * ROW_H);
    const ends = [y(group.id), Math.max(...rows)].map((v) => Math.abs(v - y(task(696))));
    expect(Math.min(...ends)).toBeLessThanOrEqual(ROW_H);
    expect(Math.abs(y(`pr:${project}#pr395`) - y(task(696)))).toBeLessThanOrEqual(ROW_H);

    const loose = (t.nodes.get(task(697)) as GNode).children;
    expect(loose).toHaveLength(3);
    expect(loose.every((k) => k.kind === 'sub')).toBe(true);
    expect(loose.map((k) => Math.sign(y(k.id) - y(task(697)))).sort((a, b) => a - b)).toEqual([-1, 0, 1]);

    const prs = [...t.nodes.values()].filter((n) => n.kind === 'pr');
    expect(prs).toHaveLength(6);
    const groupSpan = [y(group.id), Math.max(...rows)];
    for (const n of prs) {
      if (!n.stackOn) continue;
      const [top, bottom] = [y(n.id), y(n.stackOn)].sort((a, b) => a - b);
      const between = prs.filter((o) => y(o.id) > top + 1 && y(o.id) < bottom - 1 && o.stackOn !== n.stackOn);
      expect(between.map((o) => o.label)).toEqual([]);
      expect(bottom < groupSpan[0] || top > groupSpan[1]).toBe(true);
    }

    const tasks = (t.nodes.get(task(696))?.parent as string) ?? '';
    // A gap in the tasks' column only beside a task's own subagents.
    const column = [...(t.nodes.get(tasks) as GNode).children].sort((a, b) => y(a.id) - y(b.id));
    for (let i = 1; i < column.length; i++)
      if (column[i].id !== task(696)) expect(y(column[i].id) - y(column[i - 1].id)).toBeLessThanOrEqual(2 * ROW_H);
      else expect(y(group.id) - y(column[i - 1].id)).toBeLessThanOrEqual(2 * ROW_H);
  });

  test('a stack stays one readable column wherever its tasks sit: a task nobody follows joins its project, and a bracket never runs past another row', () => {
    const project = '/mock/ouijit';
    const chat = (id: string, taskNumber: number | null, role: OrchChat['role'] = 'card'): OrchChat => ({
      id,
      kind: 'chat',
      role,
      label: id,
      projectPath: role === 'home' ? null : project,
      taskNumber,
      automation: null,
      agent: 'claude',
      mode: null,
      sandboxed: false,
      status: 'idle',
      step: null,
      subagents: [],
      background: [],
      context: null,
      activeAt: NOW,
    });
    const stack: [number, number, string][] = [
      [660, 367, 'main'],
      [686, 391, 'b660'],
      [694, 392, 'b686'],
      [695, 394, 'b694'],
      [696, 395, 'b695'],
      [697, 396, 'b695'],
      [704, 409, 'main'],
    ];
    const lead = [686, 694, 695, 704].map((n) => ({ chat: 'lead', subject: `${project}#${n}` }));
    const forks = [696, 697].map((n) => ({ chat: 'chat695', subject: `${project}#${n}` }));
    const build = (follows: { chat: string; subject: string }[]) => {
      const part = emptyPart('local', 'This Mac');
      part.chats.push(chat('home', null, 'home'), chat('lead', null), chat('tail', null));
      for (const [n, pr, base] of stack) {
        part.tasks.push({
          key: `${project}#${n}`,
          projectPath: project,
          number: n,
          name: `Task ${n}`,
          status: 'in_progress',
          branch: `b${n}`,
          mergeTarget: null,
          parentNumber: null,
          pr,
          issue: null,
        });
        part.chats.push(chat(`chat${n}`, n));
        part.prs.push({
          key: `${project}#pr${pr}`,
          projectPath: project,
          number: pr,
          title: `PR ${pr}`,
          state: 'open',
          isDraft: false,
          head: `b${n}`,
          base,
          additions: 1,
          deletions: 1,
        } as OrchPr);
      }
      part.follows = follows;
      const folds = Object.fromEntries(part.tasks.map((task) => [`task:${task.key}`, false]));
      const t = tree({ parts: [part] }, { folds });
      const L = layout(t, 1400, 900, measure);
      const prs = [...t.nodes.values()].filter((n) => n.kind === 'pr');
      expect(prs).toHaveLength(7);
      const drawn = prs.filter((n) => n.stackOn && bracket(t, L.spots, n)).map((n) => n.label);
      for (const n of prs.filter((k) => k.stackOn)) expect(L.spots.get(n.id)?.x).toBe(L.spots.get(n.stackOn!)?.x);
      return { t, drawn };
    };
    const every = ['PR 391', 'PR 392', 'PR 394', 'PR 395', 'PR 396'];

    const nested = build([...lead, ...forks, { chat: 'chat686', subject: `${project}#660` }]);
    expect(nested.t.nodes.get(`task:${project}#660`)?.parent).toBe(`task:${project}#686`);
    expect(nested.drawn).toEqual(every);

    const unfollowed = build([...lead, ...forks]);
    expect(unfollowed.t.nodes.get(`task:${project}#660`)?.parent).toBe('lead');
    expect(unfollowed.drawn).toEqual(every);

    const apart = build([
      ...lead,
      { chat: 'lead', subject: `${project}#660` },
      { chat: 'home', subject: `${project}#696` },
      { chat: 'tail', subject: `${project}#697` },
    ]);
    expect(apart.drawn).toEqual(every.filter((label) => label !== 'PR 396'));
  });
  test('a stack runs from its farthest pull request down to the one on main, forks keep their branches together, tasks keep the same order folded or not, and each bracket carries a triangle halfway pointing to its base', () => {
    const project = '/mock/ouijit';
    const part = emptyPart('local', 'This Mac');
    part.chats.push({
      id: 'lead',
      kind: 'chat',
      role: 'card',
      label: 'lead',
      projectPath: project,
      taskNumber: null,
      automation: null,
      agent: 'claude',
      mode: null,
      sandboxed: false,
      status: 'idle',
      step: null,
      subagents: [],
      background: [],
      context: null,
      activeAt: NOW,
    });
    const prs: [number | null, number, string, string][] = [
      [707, 0, '', ''],
      [704, 409, 'faster', 'main'],
      [697, 396, 'blood', 'suite'],
      [696, 395, 'go', 'suite'],
      [695, 394, 'suite', 'overview'],
      [694, 392, 'overview', 'automations'],
      [686, 391, 'automations', 'ouid'],
      [660, 367, 'ouid', 'main'],
      [null, 393, 'nightly', 'ouid'],
    ];
    for (const [n, pr, head, base] of prs) {
      if (n != null) {
        part.tasks.push({
          key: `${project}#${n}`,
          projectPath: project,
          number: n,
          name: `Task ${n}`,
          status: 'in_progress',
          branch: head || `b${n}`,
          mergeTarget: null,
          parentNumber: null,
          pr: pr || null,
          issue: null,
        });
        part.follows.push({ chat: 'lead', subject: `${project}#${n}` });
      }
      if (pr)
        part.prs.push({
          key: `${project}#pr${pr}`,
          projectPath: project,
          number: pr,
          title: `PR ${pr}`,
          state: 'open',
          isDraft: false,
          head,
          base,
          additions: 1,
          deletions: 1,
        } as OrchPr);
    }
    const spreads = ['group:lead:task'];
    const order = (t: ReturnType<typeof tree>, L: ReturnType<typeof layout>, kind: GNode['kind']) =>
      [...t.nodes.values()]
        .filter((n) => n.kind === kind)
        .sort((a, b) => (L.spots.get(a.id)?.y ?? 0) - (L.spots.get(b.id)?.y ?? 0))
        .map((n) => n.label);
    const tasks = ['Task 697', 'Task 696', 'Task 695', 'Task 694', 'Task 686', 'Task 660', 'Task 704', 'Task 707'];

    const folded = tree({ parts: [part] }, { spreads });
    expect(order(folded, layout(folded, 1400, 900, measure), 'task')).toEqual(tasks);

    const folds = Object.fromEntries(part.tasks.map((task) => [`task:${task.key}`, false]));
    const t = tree({ parts: [part] }, { spreads, folds });
    const L = layout(t, 1400, 900, measure);
    expect(order(t, L, 'task')).toEqual(tasks);
    expect(order(t, L, 'pr')).toEqual(['PR 396', 'PR 395', 'PR 394', 'PR 392', 'PR 391', 'PR 393', 'PR 367', 'PR 409']);
    for (const n of t.nodes.values())
      if (n.kind === 'pr' && n.ref.kind === 'pr' && n.ref.owned)
        expect(L.spots.get(n.id)?.y).toBe(L.spots.get(n.parent as string)?.y);

    const brackets = [...t.nodes.values()].flatMap((n) => {
      const q = bracket(t, L.spots, n);
      return q ? [{ n, q }] : [];
    });
    expect(brackets.map(({ n }) => n.label).sort()).toEqual([
      'PR 391',
      'PR 392',
      'PR 393',
      'PR 394',
      'PR 395',
      'PR 396',
    ]);
    const out = (label: string) =>
      Math.min(...(brackets.find(({ n }) => n.label === label)?.q.c ?? []).filter((_, i) => i % 2 === 0));
    expect(out('PR 396')).toBeLessThan(out('PR 395'));
    expect(out('PR 391')).toBeLessThan(out('PR 393'));

    const tips: { x: number; y: number }[] = [];
    let first: { x: number; y: number } | null = null;
    const ctx = blindContext();
    Object.assign(ctx, {
      beginPath: () => (first = null),
      moveTo: (x: number, y: number) => (first ??= { x, y }),
      fill: () => ctx.fillStyle === 'EDGE' && first && tips.push(first),
    });
    drawFrame(
      {
        ctx,
        tree: t,
        layout: L,
        place: L.spots,
        colors: { edge: 'EDGE', ground: 'GROUND' } as Colors,
        t: 0,
        now: NOW,
        view: { x: 0, y: 0, w: L.width, h: L.height },
        packets: [],
        still: true,
        mouse: null,
        unreachable: new Set(),
      },
      null,
      L,
      false,
    );
    expect(tips).toHaveLength(brackets.length);
    for (const { n, q } of brackets) {
      const mark = stackMark(q);
      const pts = Array.from({ length: 201 }, (_, k) => along(q, k / 200));
      const run = pts.map((p, k) => (k ? Math.hypot(p[0] - pts[k - 1][0], p[1] - pts[k - 1][1]) : 0));
      const upTo = run.map((_, k) => run.slice(0, k + 1).reduce((a, b) => a + b, 0));
      const at = pts.reduce(
        (best, p, k) =>
          Math.hypot(p[0] - mark.x, p[1] - mark.y) < Math.hypot(pts[best][0] - mark.x, pts[best][1] - mark.y)
            ? k
            : best,
        0,
      );
      expect(upTo[at] / upTo[200]).toBeCloseTo(0.5, 1);
      expect(mark.dy).toBeGreaterThan(0.9);
      expect(L.spots.get(n.stackOn as string)!.y).toBeGreaterThan(L.spots.get(n.id)!.y);
      expect(tips.some((p) => Math.hypot(p.x - mark.x, p.y - (mark.y + 3)) < 0.5)).toBe(true);
    }
  });

  test('children fan above and below their parent, subagents like any other, and a task stays level with its own pull request', () => {
    const project = '/mock/ouijit';
    const build = (subagents: number) => {
      const part = emptyPart('local', 'This Mac');
      const chat = (id: string, over: Partial<OrchChat> = {}): OrchChat => ({
        id,
        kind: 'chat',
        role: 'card',
        label: id,
        projectPath: project,
        taskNumber: null,
        automation: null,
        agent: 'claude',
        mode: null,
        sandboxed: false,
        status: 'idle',
        step: null,
        subagents: [],
        background: [],
        context: null,
        activeAt: NOW,
        ...over,
      });
      part.chats.push(
        chat('home', { role: 'home', projectPath: null }),
        chat('meza', { projectPath: '/mock/meza' }),
        chat('lead', {
          status: 'working',
          subagents: Array.from({ length: subagents }, (_, i) => ({
            id: `slice${i}`,
            title: `Slice ${i}`,
            agentType: 'general-purpose',
            startedAt: NOW,
          })),
        }),
        chat('amulet', { projectPath: '/mock/amulet' }),
      );
      for (const id of ['meza', 'lead', 'amulet']) part.follows.push({ chat: 'home', subject: id });
      for (const [n, pr] of [
        [695, null],
        [696, null],
        [697, null],
        [704, 409],
        [705, 411],
      ] as const) {
        part.tasks.push({
          key: `${project}#${n}`,
          projectPath: project,
          number: n,
          name: `Task ${n}`,
          status: 'in_progress',
          branch: `b${n}`,
          mergeTarget: null,
          parentNumber: null,
          pr,
          issue: null,
        });
        part.follows.push({ chat: 'lead', subject: `${project}#${n}` });
        if (pr)
          part.prs.push({
            key: `${project}#pr${pr}`,
            projectPath: project,
            number: pr,
            title: `PR ${pr}`,
            state: 'open',
            isDraft: false,
            head: `b${n}`,
            base: 'main',
            additions: 1,
            deletions: 1,
          } as OrchPr);
      }
      const folds = Object.fromEntries(part.tasks.map((task) => [`task:${task.key}`, false]));
      const t = tree({ parts: [part] }, { folds });
      const L = layout(t, 1100, 700, measure);
      const y = (id: string) => L.spots.get(id)?.y as number;
      const offsets = (id: string, kind?: GNode['kind']) =>
        (t.nodes.get(id) as GNode).children.filter((k) => !kind || k.kind === kind).map((k) => y(k.id) - y(id));
      return { t, y, offsets };
    };

    for (const [subagents, children] of [
      [0, 5],
      [2, 7],
      [7, 6],
    ]) {
      const { t, y, offsets } = build(subagents);
      for (const [id, count] of [
        ['home', 3],
        ['lead', children],
      ] as const) {
        const from = offsets(id);
        expect(from).toHaveLength(count);
        expect(Math.min(...from)).toBeLessThan(0);
        expect(Math.max(...from)).toBeGreaterThan(0);
        expect(from.reduce((a, b) => a + b, 0) / count).toBeCloseTo(0);
      }
      for (const n of t.nodes.values()) if (n.kind === 'pr') expect(y(n.id)).toBe(y(n.parent as string));
    }
    expect(
      build(2)
        .offsets('lead', 'sub')
        .some((v) => v < 0),
    ).toBe(true);
  });
});
