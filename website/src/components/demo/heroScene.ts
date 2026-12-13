import type { FollowedFixture } from '../../ouijit-ui/components/chat/types';
import type { TaskWithWorkspace } from '../../ouijit-ui/types';
import type { SidebarProject, SidebarSession } from './MockSidebar';
import { HERO, HERO_NUMBERS, PROJECT, SIDE_ORDER, SIDE_TASKS, nameOf } from './heroStories';

export const PTY_PREFIX = 'capture-chat-';
export const ptyOf = (n: number) => `${PTY_PREFIX}${n}`;
export const isRunning = (n: number) => n === HERO.running || SIDE_TASKS[n]?.status === 'in_progress';

const atRest = [HERO.unread, HERO.running, ...HERO.read];

/** `seen` is the tasks whose news the visitor has opened, which clears their unread dot. */
export function heroSidebarProjects(seen: number[]): SidebarProject[] {
  return SIDE_ORDER.map(({ project, numbers }) => {
    const listed = project === PROJECT ? [...atRest, ...numbers] : numbers;
    const tasks: TaskWithWorkspace[] = listed.map((n) => ({
      taskNumber: n,
      name: nameOf(n),
      status: isRunning(n) ? 'in_progress' : 'in_review',
      createdAt: '2026-12-08T09:00:00Z',
    }));
    const sessionsByTask: Record<number, SidebarSession[]> = Object.fromEntries(
      listed.map((n) => [
        n,
        [
          {
            ptyId: ptyOf(n),
            label: nameOf(n),
            chat: true,
            status: isRunning(n) ? 'thinking' : 'ready',
            unread: HERO_NUMBERS.includes(n) && !isRunning(n) && !seen.includes(n),
          },
        ],
      ]),
    );
    return { project, tasks, sessionsByTask };
  });
}

export function heroFollowing(seen: number[]): FollowedFixture[] {
  return atRest.map((n) => ({
    kind: 'task',
    key: `t${n}`,
    name: nameOf(n),
    project: PROJECT.name,
    status: n === HERO.running ? 'in_progress' : 'in_review',
    state: n === HERO.running ? 'thinking' : seen.includes(n) ? null : 'unread',
    usage: { used: 41_000, window: 200_000 },
  }));
}
