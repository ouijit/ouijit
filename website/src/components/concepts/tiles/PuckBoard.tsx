import type { ReactNode } from 'react';
import { KanbanColumnView } from '../../../ouijit-ui/components/kanban/KanbanColumnView';
import { KanbanCardView } from '../../../ouijit-ui/components/kanban/KanbanCardView';
import { DEFAULT_DISPLAY_STATE, type TerminalDisplayState } from '../../../ouijit-ui/terminalDisplay';
import type { TaskStatus, TaskWithWorkspace } from '../../../ouijit-ui/types';

interface Puck {
  n: number;
  name: string;
  activity: string;
  status: 'thinking' | 'ready';
  accent?: boolean;
}

const COLUMNS: { status: TaskStatus; label: string; pucks: Puck[] }[] = [
  {
    status: 'todo',
    label: 'To Do',
    pucks: [
      { n: 16, name: 'Bump Electron to 46', activity: 'Queued', status: 'ready' },
      { n: 17, name: 'Add a trash retention setting', activity: 'Queued', status: 'ready' },
      { n: 18, name: 'Zoom In does nothing on Linux', activity: 'From issue #412', status: 'ready' },
      { n: 19, name: 'Copy a chat as Markdown', activity: 'Queued', status: 'ready' },
    ],
  },
  {
    status: 'in_progress',
    label: 'In Progress',
    pucks: [
      {
        n: 14,
        name: 'Fix the flaky worktree cleanup test',
        activity: 'Running npx vitest run worktree',
        status: 'thinking',
      },
      {
        n: 15,
        name: 'Write the 1.12 page',
        activity: 'Waiting on you',
        status: 'ready',
        accent: true,
      },
      { n: 12, name: 'Cut cold start time', activity: 'Reading src/main.ts', status: 'thinking' },
      { n: 11, name: 'Bump nono to 0.83', activity: 'Running the sandbox tests', status: 'thinking' },
    ],
  },
  {
    status: 'in_review',
    label: 'In Review',
    pucks: [
      { n: 10, name: 'Refresh the README screenshots', activity: 'All 9 scenes retaken', status: 'ready' },
      { n: 13, name: 'Fix the double spawn when a task is started twice', activity: 'Ready for review', status: 'ready' },
      { n: 9, name: 'Pin Node to 22', activity: 'Ready for review', status: 'ready' },
      { n: 8, name: 'Move the shell prompt to Starship', activity: 'Ready for review', status: 'ready' },
    ],
  },
];

function display(n: number, activity: string, status: 'thinking' | 'ready'): TerminalDisplayState {
  return { ...DEFAULT_DISPLAY_STATE, ptyId: `puck-${n}`, projectPath: '', label: activity, status };
}

function card(p: Puck, status: TaskStatus): ReactNode {
  const task: TaskWithWorkspace = {
    taskNumber: p.n,
    name: p.name,
    status,
    branch: `t-${p.n}`,
    createdAt: '2026-12-08T09:00:00Z',
  };
  return <KanbanCardView task={task} connectedDisplays={[display(p.n, p.activity, p.status)]} />;
}

/**
 * The board as a plane of pucks for the macro shot. Rendered on the server, so
 * the copies the depth of field stacks are the same markup frame for frame.
 */
export function PuckBoard({ columns = [1, 2] }: { columns?: number[] }) {
  return (
    <div className="ct-puck-board">
      {columns.map((i) => COLUMNS[i]).map((col) => (
        <KanbanColumnView key={col.status} status={col.status} label={col.label} count={col.pucks.length}>
          {col.pucks.map((p) => (
            <div key={p.n} className={`ct-puck${p.accent ? ' ct-puck--accent' : ''}`}>
              {card(p, col.status)}
            </div>
          ))}
        </KanbanColumnView>
      ))}
    </div>
  );
}

/** The same board flat, as the app draws it: one panel, cards as rows. */
export function BoardPanel({ columns = [1, 2] }: { columns?: number[] }) {
  return (
    <div
      className="glass-bevel relative flex rounded-[14px] overflow-hidden border border-bezel-panel"
      style={{ background: 'var(--color-terminal-bg)', boxShadow: 'var(--shadow-panel)', height: '100%' }}
    >
      {columns.map((i) => {
        const col = COLUMNS[i];
        return (
          <KanbanColumnView key={col.status} status={col.status} label={col.label} count={col.pucks.length}>
            {col.pucks.map((p) => (
              <div key={p.n}>{card(p, col.status)}</div>
            ))}
          </KanbanColumnView>
        );
      })}
    </div>
  );
}

/** One card lifted off the board, as its own small panel. */
export function LoneCard({ n }: { n: number }) {
  const col = COLUMNS.find((c) => c.pucks.some((p) => p.n === n))!;
  const p = col.pucks.find((x) => x.n === n)!;
  return (
    <div
      className="glass-bevel relative rounded-[14px] overflow-hidden border border-bezel-panel"
      style={{ background: 'var(--color-terminal-bg)' }}
    >
      {card(p, col.status)}
    </div>
  );
}
