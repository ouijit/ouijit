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
  then?: { activity: string; status: 'thinking' | 'ready' };
}

const COLUMNS: { status: TaskStatus; label: string; pucks: Puck[] }[] = [
  {
    status: 'in_progress',
    label: 'In Progress',
    pucks: [
      {
        n: 14,
        name: 'Fix the flaky worktree cleanup test',
        activity: 'Running npx vitest run worktree',
        status: 'thinking',
        then: { activity: 'Running it 30 times to be sure', status: 'thinking' },
      },
      {
        n: 15,
        name: 'Write the release page',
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
      {
        n: 13,
        name: 'Fix the double spawn when a task is started twice',
        activity: 'Ready for review',
        status: 'ready',
      },
      { n: 9, name: 'Pin Node to 22', activity: 'Ready for review', status: 'ready' },
      { n: 8, name: 'Move the shell prompt to Starship', activity: 'Ready for review', status: 'ready' },
    ],
  },
];

function display(n: number, activity: string, status: 'thinking' | 'ready'): TerminalDisplayState {
  return { ...DEFAULT_DISPLAY_STATE, ptyId: `puck-${n}`, projectPath: '', label: activity, status };
}

function card(p: Puck, status: TaskStatus, activity = p.activity, dot = p.status): ReactNode {
  const task: TaskWithWorkspace = {
    taskNumber: p.n,
    name: p.name,
    status,
    branch: `t-${p.n}`,
    createdAt: '2026-12-08T09:00:00Z',
  };
  return <KanbanCardView task={task} connectedDisplays={[display(p.n, activity, dot)]} />;
}

/**
 * The board as a plane of pucks for the macro shot. Rendered on the server, so
 * the copies the depth of field stacks are the same markup frame for frame.
 */
export function PuckBoard() {
  return (
    <div className="ct-puck-board">
      {COLUMNS.map((col) => (
        <KanbanColumnView key={col.status} status={col.status} label={col.label} count={col.pucks.length}>
          {col.pucks.map((p) => (
            <div
              key={p.n}
              className={`glass-bevel relative border border-bezel ct-puck${p.accent ? ' ct-puck--accent' : ''}${p.then ? ' ct-puck--turn' : ''}`}
            >
              {card(p, col.status)}
              {p.then && <div className="ct-puck-then">{card(p, col.status, p.then.activity, p.then.status)}</div>}
            </div>
          ))}
        </KanbanColumnView>
      ))}
    </div>
  );
}
