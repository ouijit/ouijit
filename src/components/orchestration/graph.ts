import type {
  OrchAutomation,
  OrchChat,
  OrchPr,
  OrchSubagent,
  OrchTask,
  OrchestrationPart,
  OrchestrationSnapshot,
} from '../../orchestration/types';

export type NodeKind = 'you' | 'main' | 'project' | 'task' | 'pr' | 'auto' | 'sub' | 'group' | 'machine';

export type NodeRef =
  | { kind: 'you' }
  | { kind: 'chat'; chat: OrchChat }
  | { kind: 'task'; task: OrchTask; sessions: OrchChat[] }
  /** `task` is the first task that owns it, or for one no task owns, the nearest task in its stack. */
  | { kind: 'pr'; pr: OrchPr; task: OrchTask; owned: boolean; under: string | null }
  | { kind: 'auto'; automation: OrchAutomation; runs: OrchChat[] }
  | { kind: 'sub'; sub: OrchSubagent; of: string }
  | { kind: 'group' }
  | { kind: 'machine'; part: OrchestrationPart };

export interface GNode {
  id: string;
  kind: NodeKind;
  label: string;
  host: string;
  projectPath: string | null;
  /** Leads with a chat bubble rather than a bare badge or glyph. */
  chat: boolean;
  working: boolean;
  needs: boolean;
  failing: boolean;
  status: string;
  /** When its chat last did anything: a task's lead chat, an automation's working run; a subagent's start. */
  activeAt: number | null;
  parent: string | null;
  children: GNode[];
  stackOn: string | null;
  /** A pull request in a task's stack that no task owns: its line from that task is dashed. */
  dashed?: boolean;
  /** Other tasks that own this pull request too, each with a line of its own. */
  also?: string[];
  /** An automation earlier in this one's own chain that it called: drawn as a return rail rather than a parent. */
  loops?: string;
  /** How many things are folded into it; 0 when it is not folded. */
  folded: number;
  items: GNode[];
  /** What it held before folding: a group's members, or a node's own children. */
  inside: GNode[];
  as?: 'task' | 'sub' | 'project';
  /** A group of tasks nobody follows. */
  loose?: boolean;
  /** A task nobody follows, under the chat that follows the rest of its project's tasks. */
  unfollowed?: boolean;
  tray?: boolean;
  ref: NodeRef;
  all: GNode[];
  was: GNode[];
}

/** Every pull request a task is linked to, or else the one found for its branch. */
export function linkedPrs(task: OrchTask): number[] {
  if (task.prs?.length) return task.prs;
  return task.pr == null ? [] : [task.pr];
}

export interface Tree {
  root: GNode;
  nodes: Map<string, GNode>;
  /** Session ids and subject keys to the node drawn for them. */
  nodeOf: Map<string, string>;
  alias: Map<string, string>;
  total: number;
}

export interface ViewState {
  folds: Record<string, boolean>;
  spreads: string[];
}

export const MANY = 6;
export const SPREAD_MAX = 12;
export const ROW_H = 58;

const NOT_REACHABLE = 'Not reachable';

export function agoWords(at: number, now: number): string {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

export function untilWords(at: number, now: number): string {
  const m = Math.max(0, Math.round((at - now) / 60000));
  if (m < 1) return 'due now';
  if (m < 90) return `in ${m}m`;
  if (m < 2880) return `in ${Math.round(m / 60)}h`;
  return `in ${Math.round(m / 1440)}d`;
}

function idleWords(activeAt: number | null, now: number): string {
  if (!activeAt) return 'idle';
  const ago = agoWords(activeAt, now);
  return ago === 'just now' ? 'idle a moment' : `idle ${ago.replace(/ ago$/, '')}`;
}

function chatWords(chat: OrchChat, now: number): string {
  if (chat.status === 'needs-you') return 'needs you';
  if (chat.status === 'working') return chat.step || 'working';
  if (chat.status === 'failed') return 'failed';
  return idleWords(chat.activeAt, now);
}

export const CHECKS_WORDS: Record<OrchPr['checks'], string | null> = {
  success: 'passing',
  failure: 'failing',
  pending: 'running',
  none: null,
};

export const REVIEW_WORDS: Record<string, string> = {
  APPROVED: 'approved',
  CHANGES_REQUESTED: 'changes requested',
  REVIEW_REQUIRED: 'needs review',
};

export function prStateWord(pr: Pick<OrchPr, 'state' | 'isDraft'>): string {
  return pr.state === 'open' && pr.isDraft ? 'draft' : pr.state;
}

export function prSize(pr: Pick<OrchPr, 'additions' | 'deletions'>): string {
  return `+${pr.additions.toLocaleString()} −${pr.deletions.toLocaleString()}`;
}

function prWords(pr: OrchPr): string {
  const checks = CHECKS_WORDS[pr.checks];
  return [prStateWord(pr), checks && `checks ${checks}`, pr.review && REVIEW_WORDS[pr.review], prSize(pr)]
    .filter(Boolean)
    .join(' · ');
}

export function automationBad(a: OrchAutomation): boolean {
  return a.state === 'failed' || a.state === 'degraded' || a.failing;
}

function node(fields: Partial<GNode> & Pick<GNode, 'id' | 'kind' | 'label' | 'host' | 'ref'>): GNode {
  return {
    projectPath: null,
    chat: false,
    working: false,
    needs: false,
    failing: false,
    status: '',
    activeAt: null,
    parent: null,
    children: [],
    stackOn: null,
    folded: 0,
    items: [],
    inside: [],
    all: [],
    was: [],
    ...fields,
  };
}

export function hierarchy(snapshot: OrchestrationSnapshot, now: number): Tree {
  const nodes = new Map<string, GNode>();
  const nodeOf = new Map<string, string>();
  const subjects = new Map<string, string[]>();
  const root = node({ id: 'you', kind: 'you', label: 'You', host: 'local', ref: { kind: 'you' } });
  nodes.set(root.id, root);
  const put = (n: GNode, ...keys: string[]): GNode => {
    nodes.set(n.id, n);
    nodeOf.set(n.id, n.id);
    for (const key of keys) nodeOf.set(key, n.id);
    return n;
  };
  const fixed = new Map<string, string>();
  const subsOf = (owner: GNode, chat: OrchChat) => {
    for (const sub of chat.subagents) {
      const s = put(
        node({
          id: `sub:${sub.id}`,
          kind: 'sub',
          label: sub.title || 'Subagent',
          host: owner.host,
          working: true,
          status: 'working',
          activeAt: sub.startedAt,
          ref: { kind: 'sub', sub, of: owner.label },
        }),
        sub.id,
      );
      fixed.set(s.id, owner.id);
    }
  };

  const follows = snapshot.parts.flatMap((part) => part.follows);
  const unreachable = new Set(snapshot.parts.filter((p) => p.state === 'unreachable').map((p) => p.host));

  for (const part of snapshot.parts) {
    if (part.state === 'older') {
      put(
        node({
          id: `machine:${part.host}`,
          kind: 'machine',
          label: part.name,
          host: part.host,
          status: 'On an older Ouijit. Update it to see its work',
          ref: { kind: 'machine', part },
        }),
      );
      continue;
    }
    const host = part.host;
    for (const chat of part.chats.filter((c) => c.role === 'home')) {
      const n = put(
        node({
          id: chat.id,
          kind: 'main',
          label: chat.label,
          host,
          chat: chat.kind === 'chat',
          working: chat.status === 'working',
          needs: chat.status === 'needs-you',
          failing: chat.status === 'failed',
          status: chatWords(chat, now),
          activeAt: chat.activeAt,
          ref: { kind: 'chat', chat },
        }),
      );
      subjects.set(n.id, [chat.id]);
      subsOf(n, chat);
    }
    for (const chat of part.chats.filter((c) => c.role === 'card' && c.taskNumber == null)) {
      const n = put(
        node({
          id: chat.id,
          kind: 'project',
          label: chat.label,
          host,
          projectPath: chat.projectPath,
          chat: chat.kind === 'chat',
          working: chat.status === 'working',
          needs: chat.status === 'needs-you',
          failing: chat.status === 'failed',
          status: chatWords(chat, now),
          activeAt: chat.activeAt,
          ref: { kind: 'chat', chat },
        }),
      );
      subjects.set(n.id, [chat.id]);
      subsOf(n, chat);
    }

    const sessions = new Map<string, OrchChat[]>();
    for (const chat of part.chats.filter((c) => c.role === 'card' && c.taskNumber != null)) {
      const key = `${chat.projectPath}#${chat.taskNumber}`;
      sessions.set(key, [...(sessions.get(key) ?? []), chat]);
    }
    const tasks = [...part.tasks];
    for (const [key, list] of sessions) {
      if (tasks.some((t) => t.key === key)) continue;
      const first = list[0];
      tasks.push({
        key,
        projectPath: first.projectPath ?? '',
        number: first.taskNumber ?? 0,
        name: first.label,
        status: 'in_progress',
        branch: null,
        mergeTarget: null,
        parentNumber: null,
        pr: null,
        issue: null,
      });
    }
    tasks.sort((a, b) => a.number - b.number || a.projectPath.localeCompare(b.projectPath));
    const owners = new Map<string, { node: GNode; task: OrchTask }[]>();
    for (const task of tasks) {
      const list = sessions.get(task.key) ?? [];
      const lead = list.find((c) => c.status === 'needs-you') ?? list.find((c) => c.status === 'working') ?? list[0];
      const n = put(
        node({
          id: `task:${task.key}`,
          kind: 'task',
          label: task.name,
          host,
          projectPath: task.projectPath,
          working: list.some((c) => c.status === 'working'),
          needs: list.some((c) => c.status === 'needs-you'),
          status: lead ? chatWords(lead, now) : 'no agent open',
          activeAt: lead?.activeAt ?? null,
          ref: { kind: 'task', task, sessions: list },
        }),
        task.key,
        ...list.map((c) => c.id),
      );
      subjects.set(n.id, [task.key]);
      for (const chat of list) subsOf(n, chat);
      for (const number of linkedPrs(task)) {
        const key = `${task.projectPath}#${number}`;
        owners.set(key, [...(owners.get(key) ?? []), { node: n, task }]);
      }
    }
    const prNodes: GNode[] = [];
    for (const pr of part.prs) {
      const own = owners.get(`${pr.projectPath}#${pr.number}`) ?? [];
      const p = node({
        id: `pr:${pr.key}`,
        kind: 'pr',
        label: pr.title,
        host,
        projectPath: pr.projectPath,
        failing: pr.checks === 'failure',
        status: prWords(pr),
        ref: { kind: 'pr', pr, task: own[0]?.task as OrchTask, owned: own.length > 0, under: null },
      });
      if (own.length) {
        fixed.set(p.id, own[0].node.id);
        if (own.length > 1) p.also = own.slice(1).map((o) => o.node.id);
      }
      prNodes.push(p);
    }
    const prRef = (p: GNode) => p.ref as Extract<NodeRef, { kind: 'pr' }>;
    for (const p of prNodes) {
      const ref = prRef(p);
      const under =
        prNodes.find((q) => q !== p && prRef(q).pr.head === ref.pr.base) ??
        (ref.task?.parentNumber != null
          ? prNodes.find((q) => q !== p && prRef(q).task?.number === ref.task.parentNumber)
          : undefined);
      if (under) {
        p.stackOn = under.id;
        ref.under = under.label;
      }
    }
    const neighbours = (p: GNode) => prNodes.filter((q) => q.stackOn === p.id || p.stackOn === q.id);
    for (const p of prNodes) {
      if (prRef(p).owned) {
        put(p, prRef(p).pr.key);
        continue;
      }
      const seen = new Set([p.id]);
      let ring = [p];
      let owner: GNode | undefined;
      while (ring.length && !owner) {
        ring = ring.flatMap(neighbours).filter((q) => !seen.has(q.id) && seen.add(q.id));
        owner = ring.find((q) => prRef(q).owned);
      }
      if (!owner) continue;
      prRef(p).task = prRef(owner).task;
      p.dashed = true;
      fixed.set(p.id, fixed.get(owner.id) as string);
      put(p, prRef(p).pr.key);
    }

    for (const automation of part.automations) {
      const runs = part.chats.filter((c) => c.role === 'automation' && c.automation === automation.key);
      const working = automation.state === 'running' || runs.some((c) => c.status === 'working');
      const needs = automation.needsYou || runs.some((c) => c.status === 'needs-you');
      const failing = automationBad(automation);
      const run = runs.find((c) => c.status === 'working');
      const soon =
        automation.state === 'active' && automation.next
          ? `next ${untilWords(automation.next, now).replace(/^due now$/, 'run due now')}`
          : '';
      const status = working
        ? run?.step || 'working'
        : needs
          ? ['needs you', soon].filter(Boolean).join(' · ')
          : soon || (automation.state === 'active' ? 'automation' : automation.state);
      const n = put(
        node({
          id: `auto:${automation.key}`,
          kind: 'auto',
          label: automation.name,
          host,
          projectPath: automation.projectPath,
          working,
          needs,
          failing,
          status,
          activeAt: run?.activeAt ?? null,
          ref: { kind: 'auto', automation, runs },
        }),
        automation.key,
        ...runs.map((c) => c.id),
      );
      subjects.set(n.id, [automation.key]);
      for (const chat of runs) subsOf(n, chat);
    }
  }

  for (const n of nodes.values()) {
    if (n.kind === 'you') continue;
    if (unreachable.has(n.host)) {
      n.working = false;
      n.needs = false;
      n.status = NOT_REACHABLE;
    }
  }

  const parentOf = new Map<string, string>();
  for (const n of nodes.values()) {
    if (n.kind === 'you') continue;
    const pinned = fixed.get(n.id);
    if (pinned) {
      parentOf.set(n.id, pinned);
      continue;
    }
    const keys = subjects.get(n.id) ?? [];
    const lead = follows.find((f) => keys.includes(f.subject) && nodeOf.has(f.chat) && nodeOf.get(f.chat) !== n.id);
    parentOf.set(n.id, lead ? (nodeOf.get(lead.chat) as string) : root.id);
  }
  // A task nobody follows sits with its project's other tasks, under the chat that follows most of them.
  const held = new Map<string, number>();
  for (const [id, at] of parentOf) {
    const n = nodes.get(id);
    const key = `${at}\n${n?.host}\n${n?.projectPath}`;
    if (n?.kind === 'task' && at !== root.id) held.set(key, (held.get(key) ?? 0) + 1);
  }
  for (const n of nodes.values()) {
    if (n.kind !== 'task' || parentOf.get(n.id) !== root.id) continue;
    const count = (k: GNode) => held.get(`${k.id}\n${n.host}\n${n.projectPath}`) ?? 0;
    const home = [...nodes.values()]
      .filter((k) => (k.kind === 'project' || k.kind === 'main') && count(k) > 0)
      .sort((a, b) => count(b) - count(a))[0];
    if (home) {
      parentOf.set(n.id, home.id);
      n.unfollowed = true;
    }
  }
  // What a run started hangs off its automation, and an automation off the one that called it, ahead of any follow.
  for (const n of nodes.values()) {
    const by = n.ref.kind === 'task' ? n.ref.task.byAutomation : null;
    if (by && nodes.has(`auto:${by}`)) parentOf.set(n.id, `auto:${by}`);
  }
  const calls = [...nodes.values()]
    .flatMap((n) => (n.ref.kind === 'auto' && n.ref.automation.calledBy ? [{ n, ...n.ref.automation.calledBy }] : []))
    .sort((a, b) => a.at - b.at);
  for (const { n, automation } of calls) {
    const caller = nodes.get(`auto:${automation}`);
    if (!caller) continue;
    let leadsBack = false;
    for (let at = caller.id, steps = 0; at !== root.id && steps < nodes.size; at = parentOf.get(at) ?? root.id, steps++)
      if (at === n.id) leadsBack = true;
    if (leadsBack) caller.loops = n.id;
    else parentOf.set(n.id, caller.id);
  }
  const reachesRoot = (id: string): boolean => {
    const seen = new Set<string>();
    for (let at = id; at !== root.id; at = parentOf.get(at) ?? root.id) {
      if (seen.has(at)) return false;
      seen.add(at);
    }
    return true;
  };
  for (const n of nodes.values()) {
    if (n.kind === 'you') continue;
    if (!reachesRoot(n.id)) parentOf.set(n.id, root.id);
  }
  for (const n of nodes.values()) {
    if (n.kind === 'you') continue;
    const parent = nodes.get(parentOf.get(n.id) as string) as GNode;
    n.parent = parent.id;
    parent.children.push(n);
  }
  const total = nodes.size - 1;
  return { root, nodes, nodeOf, alias: new Map(), total };
}

function below(n: GNode): GNode[] {
  const out: GNode[] = [];
  const walk = (k: GNode) => {
    for (const c of k.children) {
      out.push(c);
      walk(c);
    }
  };
  walk(n);
  return out;
}

function hide(t: Tree, gone: GNode[], into: GNode): void {
  for (const g of gone) {
    t.nodes.delete(g.id);
    t.alias.set(g.id, into.id);
  }
  for (const [k, v] of t.alias) if (!t.nodes.has(v) && v !== into.id) t.alias.set(k, into.id);
}

function collapse(t: Tree, n: GNode): void {
  if (!n.children.length) return;
  const gone = n.all;
  hide(t, below(n), n);
  n.inside = n.was;
  n.children = [];
  n.folded = gone.length;
  n.items = gone;
}

export const waiting = (n: GNode) => n.needs || n.all.some((g) => g.needs);
/** Counts what is folded into it, as `waiting` does, and never overlaps it. */
export const failing = (n: GNode) => !waiting(n) && (n.failing || n.all.some((g) => g.failing));

const loud = (n: GNode) => [n, ...n.all].some((g) => g.needs || g.failing);
const quiet = (n: GNode) =>
  !n.working && !n.needs && !n.failing && n.all.every((g) => !g.working && !g.needs && !g.failing);

/** Its name and status sit above it rather than to its right, clear of the lines leaving it. */
export const wordsAbove = (n: GNode) => n.children.length > 0 && n.kind !== 'group';

export function columnOf(t: Tree, n: GNode, memo = new Map<string, number>()): number {
  const known = memo.get(n.id);
  if (known != null) return known;
  const own = (k: GNode): number => {
    const parent = k.parent ? t.nodes.get(k.parent) : undefined;
    if (k.kind === 'you') return 0;
    if (!parent || parent.kind === 'you') return 1;
    return (
      columnOf(t, parent, memo) + ((k.kind === 'auto' && parent.kind !== 'auto') || parent.kind === 'group' ? 0 : 1)
    );
  };
  if (n.kind !== 'pr') {
    const col = own(n);
    memo.set(n.id, col);
    return col;
  }
  // A stack's brackets run down one column, so every pull request in it takes the deepest column any of them would.
  const stack = new Set([n]);
  for (const at of stack)
    for (const k of t.nodes.values()) if (k.kind === 'pr' && (k.stackOn === at.id || at.stackOn === k.id)) stack.add(k);
  const col = Math.max(...[...stack].map(own));
  for (const k of stack) memo.set(k.id, col);
  return col;
}

export function tall(t: Tree): number {
  const memo = new Map<string, number>();
  const count: number[] = [];
  let trays = 0;
  for (const n of t.nodes.values()) {
    if (n.kind === 'you') continue;
    const c = columnOf(t, n, memo);
    count[c] = (count[c] ?? 0) + 1;
    if (n.tray) trays++;
  }
  return 56 + Math.max(0, ...count.filter(Boolean)) * 60 + trays * 110;
}

function restWords(rest: GNode[]): string {
  const busy = rest.filter((k) => k.working).length;
  const idle = rest.length - busy;
  return busy && idle ? `${busy} more working · ${idle} idle` : busy ? `${busy} more working` : `${idle} more idle`;
}

function group(
  t: Tree,
  parent: GNode,
  kind: 'task' | 'sub' | 'project',
  view: ViewState,
  names: (path: string) => string,
  project?: string,
): void {
  const loose = parent.kind === 'you';
  const id = `group:${parent.id}:${kind}${loose && project != null ? `:${project}` : ''}`;
  const members = parent.children.filter(
    (k) => k.kind === kind && (!loose || kind === 'project' || k.projectPath === project),
  );
  if (members.length < MANY) return;
  for (const k of members) if (view.folds[k.id] !== false) collapse(t, k);
  const weight = (k: GNode) => (waiting(k) ? 0 : failing(k) ? 1 : k.working ? 2 : 3);
  const at = parent.children.indexOf(members[0]);
  const open = view.spreads.includes(id);
  members.sort((a, b) => weight(a) - weight(b));
  const shown = open ? members.slice(0, SPREAD_MAX) : [];
  const rest = open ? members.slice(SPREAD_MAX) : members;
  const g = node({
    id,
    kind: 'group',
    as: kind,
    loose,
    label:
      kind === 'project'
        ? 'Projects'
        : loose
          ? `${names(project ?? '')} tasks`
          : kind === 'task'
            ? 'Tasks'
            : 'Subagents',
    host: members[0].host,
    projectPath: loose ? (project ?? null) : parent.projectPath,
    status: [
      loose && 'not followed by a chat',
      shown.length && rest.length && `showing ${SPREAD_MAX} · ${restWords(rest)}`,
    ]
      .filter(Boolean)
      .join(' · '),
    working: members.some((k) => k.working),
    children: shown,
    parent: parent.id,
    inside: members,
    items: members.flatMap((k) => [k, ...k.all]),
    folded: members.length,
    tray: !open,
    ref: { kind: 'group' },
  });
  t.nodes.set(id, g);
  t.nodeOf.set(id, id);
  for (const k of shown) k.parent = id;
  hide(
    t,
    rest.flatMap((k) => [k, ...below(k)]),
    g,
  );
  parent.children = parent.children.filter((k) => !members.includes(k));
  parent.children.splice(Math.max(0, Math.min(at, parent.children.length)), 0, g);
}

/**
 * Folds, groups and condenses the tree in place. What the user chose for a node always wins;
 * past `room`, quiet things fold first, and nothing that needs the user or is failing folds on its own.
 */
export function condense(t: Tree, view: ViewState, room: number, names: (path: string) => string): Tree {
  t.alias = new Map();
  for (const n of t.nodes.values()) {
    n.all = below(n);
    n.was = n.children;
  }
  const each = (fn: (n: GNode) => void) => {
    for (const n of [...t.nodes.values()]) if (n.kind !== 'you' && t.nodes.has(n.id)) fn(n);
  };
  each((n) => {
    if (view.folds[n.id] === true) collapse(t, n);
  });
  each((n) => {
    for (const kind of ['task', 'sub', 'project'] as const) group(t, n, kind, view, names);
  });
  group(t, t.root, 'project', view, names);
  for (const project of new Set(t.root.children.filter((k) => k.kind === 'task').map((k) => k.projectPath ?? ''))) {
    group(t, t.root, 'task', view, names, project);
  }
  const auto = (n: GNode) => view.folds[n.id] == null;
  const passes = [
    () => each((n) => n.kind === 'task' && auto(n) && quiet(n) && collapse(t, n)),
    () => each((n) => n.kind === 'project' && auto(n) && quiet(n) && collapse(t, n)),
    () => each((n) => n.kind === 'task' && auto(n) && !loud(n) && collapse(t, n)),
  ];
  for (const pass of passes) {
    if (tall(t) <= Math.max(360, room)) break;
    pass();
  }
  return t;
}

export function resolve(t: Tree, id: string): GNode | undefined {
  let at = t.nodeOf.get(id) ?? id;
  for (let i = 0; i < 8 && !t.nodes.has(at); i++) {
    const next = t.alias.get(at);
    if (!next) break;
    at = next;
  }
  return t.nodes.get(at);
}

export function buildTree(
  snapshot: OrchestrationSnapshot,
  view: ViewState,
  room: number,
  now: number,
  names: (path: string) => string,
): Tree {
  return condense(hierarchy(snapshot, now), view, room, names);
}
