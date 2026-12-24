import type { TaskStatus, TaskWithWorkspace } from '../../types';
import type { TerminalDisplayState } from '../../stores/terminalDisplay';
import { stackOf, terminalUnit } from '../../stores/terminalStore';

export const STAGES: TaskStatus[] = ['todo', 'in_progress', 'in_review', 'done'];

export interface TaskGroup {
  key: string;
  projectPath: string;
  taskId: number;
  /** Missing while the project's tasks are still loading, or once the task is deleted. */
  task: TaskWithWorkspace | undefined;
  /** In the order they were opened, so opening one does not move the rows. Empty for a task with none open. */
  ptyIds: string[];
}

export interface Grouped {
  tasks: TaskGroup[];
  shells: string[];
}

/** Columns whose tasks stay listed when none of their terminals are open. */
const ACTIVE_STAGES: TaskStatus[] = ['in_progress', 'in_review'];

/** The terminals in the order a group's rows list them: tasks in board order, then shells. */
export function listedOrder(grouped: Grouped): string[] {
  return [...grouped.tasks.flatMap((group) => group.ptyIds), ...grouped.shells];
}

/**
 * The tasks these terminals belong to, in board order: by column, then by
 * their place in it. `projectOrder` puts tasks from several projects in the
 * sidebar's order first. `idleIn` adds those projects' in-progress and
 * in-review tasks that have no terminal open, with no terminals under them.
 */
export function groupByTask(
  ptyIds: string[],
  displays: Record<string, Pick<TerminalDisplayState, 'projectPath' | 'taskId'>>,
  tasksByProject: Record<string, TaskWithWorkspace[]>,
  projectOrder: string[] = [],
  idleIn?: string | string[],
): Grouped {
  const groups = new Map<string, TaskGroup>();
  const shells: string[] = [];
  for (const ptyId of ptyIds) {
    const display = displays[ptyId];
    if (!display) continue;
    if (display.taskId == null) {
      shells.push(ptyId);
      continue;
    }
    const key = `${display.projectPath}#${display.taskId}`;
    const group = groups.get(key);
    if (group) group.ptyIds.push(ptyId);
    else
      groups.set(key, {
        key,
        projectPath: display.projectPath,
        taskId: display.taskId,
        task: tasksByProject[display.projectPath]?.find((t) => t.taskNumber === display.taskId),
        ptyIds: [ptyId],
      });
  }

  for (const path of idleIn === undefined ? [] : [idleIn].flat()) {
    for (const task of tasksByProject[path] ?? []) {
      const key = `${path}#${task.taskNumber}`;
      if (!ACTIVE_STAGES.includes(task.status) || groups.has(key)) continue;
      groups.set(key, { key, projectPath: path, taskId: task.taskNumber, task, ptyIds: [] });
    }
  }

  const projectRank = (path: string) => {
    const i = projectOrder.indexOf(path);
    return i < 0 ? projectOrder.length : i;
  };
  const stageRank = (task: TaskWithWorkspace | undefined) => (task ? STAGES.indexOf(task.status) : STAGES.length);
  const tasks = [...groups.values()].sort(
    (a, b) =>
      projectRank(a.projectPath) - projectRank(b.projectPath) ||
      stageRank(a.task) - stageRank(b.task) ||
      (a.task?.order ?? 0) - (b.task?.order ?? 0) ||
      a.taskId - b.taskId,
  );
  return {
    tasks,
    shells: shells.sort((a, b) => projectRank(displays[a].projectPath) - projectRank(displays[b].projectPath)),
  };
}

/**
 * Names `members` as stack units: a task whole when all its listed terminals
 * are in, so terminals it opens later join, else terminal by terminal. Under a
 * tag a task is only ever named by terminal, since its other terminals are not
 * in the group.
 */
export function unitsFor(members: Set<string>, grouped: Grouped, wholeTasks: boolean): string[] {
  const units: string[] = [];
  for (const group of grouped.tasks) {
    const inside = group.ptyIds.filter((id) => members.has(id));
    if (inside.length === 0) continue;
    if (wholeTasks && inside.length === group.ptyIds.length) {
      units.push(stackOf({ ptyId: '', projectPath: group.projectPath, taskId: group.taskId }));
    } else units.push(...inside.map(terminalUnit));
  }
  for (const ptyId of grouped.shells) if (members.has(ptyId)) units.push(terminalUnit(ptyId));
  return units;
}

export interface TagGroup {
  key: string;
  /** Null for the terminals with no tag. */
  tag: string | null;
  ptyIds: string[];
}

/** Every tag in use, alphabetically, then the untagged. A terminal is under each of its tags. */
export function groupByTag(ptyIds: string[], displays: Record<string, Pick<TerminalDisplayState, 'tags'>>): TagGroup[] {
  const tagged = new Map<string, TagGroup>();
  const untagged: string[] = [];
  for (const ptyId of ptyIds) {
    const tags = displays[ptyId]?.tags ?? [];
    if (tags.length === 0) untagged.push(ptyId);
    for (const tag of tags) {
      const key = `tag:${tag.toLowerCase()}`;
      const group = tagged.get(key) ?? tagged.set(key, { key, tag, ptyIds: [] }).get(key)!;
      if (!group.ptyIds.includes(ptyId)) group.ptyIds.push(ptyId);
    }
  }
  const groups = [...tagged.values()].sort((a, b) => a.key.localeCompare(b.key));
  if (untagged.length > 0) groups.push({ key: 'tag:', tag: null, ptyIds: untagged });
  return groups;
}

export function formatSince(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

/** One line of a list, or the line a task's several sessions hang from. */
export type RowEntry =
  | { kind: 'task'; group: TaskGroup }
  | { kind: 'shell'; ptyId: string }
  | { kind: 'home'; id: string };

type Placed = Pick<TerminalDisplayState, 'projectPath' | 'surface'>;

/**
 * Rows a project at a time, in the order `grouped` ranks them: each project's
 * chats, then its tasks in board order, then its other terminals.
 */
export function byProject(grouped: Grouped, displays: Record<string, Placed>): RowEntry[] {
  const paths: string[] = [];
  const seen = (path: string) => paths.includes(path) || paths.push(path);
  for (const group of grouped.tasks) seen(group.projectPath);
  for (const id of grouped.shells) seen(displays[id].projectPath);
  const isChat = (id: string) => displays[id].surface === 'chat';
  return paths.flatMap((path) => {
    const shells = grouped.shells.filter((id) => displays[id].projectPath === path);
    return [
      ...shells.filter(isChat).map((ptyId): RowEntry => ({ kind: 'shell', ptyId })),
      ...grouped.tasks
        .filter((group) => group.projectPath === path)
        .map((group): RowEntry => ({ kind: 'task', group })),
      ...shells.filter((id) => !isChat(id)).map((ptyId): RowEntry => ({ kind: 'shell', ptyId })),
    ];
  });
}

/** Most recent first, by when each last changed state; a task by its latest session, or when it was made. */
export function byRecency(
  entries: RowEntry[],
  displays: Record<string, Pick<TerminalDisplayState, 'statusSince'>>,
  homeActiveAt: (id: string) => number,
): RowEntry[] {
  const at = (entry: RowEntry): number => {
    if (entry.kind === 'home') return homeActiveAt(entry.id);
    if (entry.kind === 'shell') return displays[entry.ptyId]?.statusSince ?? 0;
    if (entry.group.ptyIds.length === 0) return Date.parse(entry.group.task?.createdAt ?? '') || 0;
    return Math.max(...entry.group.ptyIds.map((id) => displays[id]?.statusSince ?? 0));
  };
  return entries
    .map((entry) => ({ entry, at: at(entry) }))
    .sort((a, b) => b.at - a.at)
    .map(({ entry }) => entry);
}

/** The tasks and shells among `entries`, for naming a selection as stack units. */
export function groupedOf(entries: RowEntry[]): Grouped {
  return {
    tasks: entries.flatMap((entry) => (entry.kind === 'task' ? [entry.group] : [])),
    shells: entries.flatMap((entry) => (entry.kind === 'shell' ? [entry.ptyId] : [])),
  };
}
