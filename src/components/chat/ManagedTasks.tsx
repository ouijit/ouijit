import { useEffect, useMemo, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { Icon } from '../terminal/Icon';
import { useAsking, wantsYou } from '../terminal/wantsYou';
import { GroupMark, SidebarRow, mostUrgent, useProjectName, type GroupState } from '../sidebar/SidebarRows';
import { StageIcon } from '../sidebar/StageIcon';
import { focusTerminal, openTaskTerminal, reopenProjectChat } from '../navigation';
import { ContextMenu } from '../ui/ContextMenu';
import { useAppStore } from '../../stores/appStore';
import { useHomeChatStore } from '../../stores/homeChatStore';
import { useTerminalStore } from '../../stores/terminalStore';
import { loadCardChats, useChatStore } from '../../stores/chatStore';
import { BackgroundDots } from './ChatBackground';
import { ContextUsage } from './ContextUsage';
import { loadTasks } from '../../stores/projectDataStore';
import { UNTITLED_CHAT, taskKey, type FollowedRef } from '../../chat/preferences';
import type { TaskWithWorkspace } from '../../types';

const NONE: FollowedRef[] = [];

interface Managed {
  projectPath: string;
  task: TaskWithWorkspace;
}

/** The task's terminals and chats, most recently used first, as its sidebar row orders them. */
function taskSessions(s: ReturnType<typeof useTerminalStore.getState>, { projectPath, task }: Managed): string[] {
  return s.order.filter(
    (id) => s.displayStates[id]?.projectPath === projectPath && s.displayStates[id]?.taskId === task.taskNumber,
  );
}

/** A task's state as its sidebar row shows it: what most needs the user across its sessions; null with none open. */
function taskState(
  s: ReturnType<typeof useTerminalStore.getState>,
  managed: Managed,
  asking: string[],
): GroupState | null {
  const ids = taskSessions(s, managed);
  if (ids.length === 0) return null;
  return mostUrgent(
    ids.map((id): GroupState =>
      wantsYou(s, id, asking) ? 'unread' : s.displayStates[id]?.status === 'thinking' ? 'thinking' : 'ready',
    ),
  );
}

/**
 * Work its chats left running after their turns, and whether a turn is still
 * going in any of its sessions. Only then is the row's mark the thinking one;
 * background work alone moves where the mark is instead.
 */
function useBackground(managed: Managed): { count: number; turn: boolean } {
  const ids = useTerminalStore(useShallow((s) => taskSessions(s, managed)));
  const thinking = useTerminalStore(useShallow((s) => ids.map((id) => s.displayStates[id]?.status === 'thinking')));
  return useChatStore(
    useShallow((s) => {
      let count = 0;
      let turn = false;
      ids.forEach((id, i) => {
        const info = s.sessions[id]?.info;
        count += info?.background?.length ?? 0;
        if (info ? info.status === 'running' : thinking[i]) turn = true;
      });
      return { count, turn };
    }),
  );
}

/** How full the context is in the task's most recently used chat that has reported it. */
function useUsage(managed: Managed) {
  const ids = useTerminalStore(useShallow((s) => taskSessions(s, managed)));
  return useChatStore((s) => ids.map((id) => s.sessions[id]?.info.usage).find((usage) => usage?.contextTokens));
}

const Muted = () => (
  <span role="img" aria-label="Turns muted" className="flex shrink-0">
    <Icon name="bell-simple-slash" className="w-3 h-3 text-text-tertiary" />
  </span>
);

function ManagedRow({ managed, state, quiet }: { managed: Managed; state: GroupState | null; quiet: boolean }) {
  const { projectPath, task } = managed;
  const projectName = useProjectName(projectPath);
  const background = useBackground(managed);
  const usage = useUsage(managed);
  const backgroundOnly = background.count > 0 && !background.turn && state === 'thinking';
  const open = () => {
    const [front] = taskSessions(useTerminalStore.getState(), managed);
    if (front) void focusTerminal(front, { projectPath });
    else void openTaskTerminal(projectPath, task);
  };
  return (
    <SidebarRow
      icon={<StageIcon status={task.status} />}
      title={task.name || `T-${task.taskNumber}`}
      tooltip={`${task.name} · ${projectName}`}
      bright={false}
      faint={!state}
      unread={state === 'unread'}
      detail={
        background.count > 0 ? (
          <span className="flex items-center gap-1">
            {background.turn && (
              <span className="flex scale-75 -mr-0.5">
                <BackgroundDots />
              </span>
            )}
            {background.count} in background · {projectName}
          </span>
        ) : (
          projectName
        )
      }
      end={
        <>
          {quiet && <Muted />}
          {!!usage?.contextWindow && <ContextUsage usage={usage} size={14} />}
          {backgroundOnly ? (
            <span
              className="w-3.5 flex items-center justify-center shrink-0"
              data-testid="group-mark"
              data-state="background"
            >
              <BackgroundDots />
            </span>
          ) : (
            state && <GroupMark state={state} />
          )}
        </>
      }
      onClick={open}
    />
  );
}

type FollowedChat = Extract<FollowedRef, { chat: string }>;

type Followed = ({ key: string; managed: Managed } | { key: string; chat: FollowedChat }) & { quiet: boolean };

/** A chat's state as its sidebar row shows it; null while its card is closed. */
function chatState(s: ReturnType<typeof useTerminalStore.getState>, id: string, asking: string[]): GroupState | null {
  const display = s.displayStates[id];
  if (!display) return null;
  return wantsYou(s, id, asking) ? 'unread' : display.status === 'thinking' ? 'thinking' : 'ready';
}

async function openChat({ chat: id, projectPath }: FollowedChat): Promise<void> {
  if (useTerminalStore.getState().displayStates[id]) return void focusTerminal(id, { projectPath });
  if (!useChatStore.getState().cardChats[projectPath]) await loadCardChats(projectPath);
  const summary = useChatStore.getState().cardChats[projectPath]?.find((chat) => chat.id === id);
  if (summary) await reopenProjectChat(projectPath, summary);
}

function ChatRow({ chat, state, quiet }: { chat: FollowedChat; state: GroupState | null; quiet: boolean }) {
  const projectName = useProjectName(chat.projectPath);
  const shown = useTerminalStore((s) => s.displayStates[chat.chat]?.label);
  const label = shown || chat.label || UNTITLED_CHAT;
  return (
    <SidebarRow
      icon={<Icon name="chat-circle" className="w-3.5 h-3.5 text-text-tertiary" />}
      title={label}
      tooltip={`${label} · ${projectName}`}
      bright={false}
      faint={!state}
      unread={state === 'unread'}
      detail={projectName}
      end={
        <>
          {quiet && <Muted />}
          {state && <GroupMark state={state} />}
        </>
      }
      onClick={() => void openChat(chat)}
    />
  );
}

/** A row's menu, from a right-click or, as macOS has no key that fires contextmenu, Shift+F10 and the menu key. */
function Unfollowable({ subject, quiet, children }: { subject: string; quiet: boolean; children: ReactNode }) {
  const [menu, setMenu] = useState<{ x: number; y: number; keyboard: boolean } | null>(null);
  const openMenu = (e: MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    setMenu({ x: e.clientX, y: e.clientY, keyboard: false });
  };
  const openMenuFromKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!(e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10'))) return;
    e.preventDefault();
    const box = e.currentTarget.getBoundingClientRect();
    setMenu({ x: box.left + 10, y: box.bottom, keyboard: true });
  };
  return (
    <div onContextMenu={openMenu} onKeyDown={openMenuFromKey}>
      {children}
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          autoFocus={menu.keyboard}
          items={[
            {
              label: quiet ? 'Unmute turns' : 'Mute turns',
              icon: quiet ? 'bell-simple' : 'bell-simple-slash',
              onClick: () => void window.api.chat.setFollowQuiet(subject, !quiet),
            },
            { label: 'Unfollow', icon: 'minus-circle', onClick: () => void window.api.chat.unfollow(subject) },
          ]}
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  );
}

function countLabel(items: Followed[]): string {
  const tasks = items.filter((item) => 'managed' in item).length;
  if (tasks === items.length) return `${tasks} tasks`;
  if (tasks === 0) return `${items.length} chats`;
  return `${items.length} tasks and chats`;
}

/**
 * The tasks and chats a chat follows, as the sidebar shows them: each one's
 * state, a click away from its card, and muted or unfollowed from its menu. A task
 * leaves once it is done or no longer followed. More than one folds behind a
 * count whose one mark is what most needs the user.
 */
export function ManagedTasks({ conversation }: { conversation: string }) {
  const [open, setOpen] = useState(false);
  const refs = useHomeChatStore((s) => s.following[conversation] ?? NONE);
  const found = useAppStore(
    useShallow((s) =>
      refs.map((ref) =>
        'chat' in ref
          ? null
          : (s.taskCacheByProject[ref.projectPath]?.find((t) => t.taskNumber === ref.taskNumber) ?? null),
      ),
    ),
  );
  const items = useMemo(
    () =>
      refs.flatMap((ref, i): Followed[] => {
        const quiet = ref.quiet === true;
        if ('chat' in ref) return [{ key: ref.chat, chat: ref, quiet }];
        const task = found[i];
        return task && task.status !== 'done'
          ? [{ key: taskKey(ref.projectPath, task.taskNumber), managed: { projectPath: ref.projectPath, task }, quiet }]
          : [];
      }),
    [refs, found],
  );
  const unloaded = useAppStore(
    useShallow((s) =>
      [...new Set(refs.flatMap((ref) => ('chat' in ref ? [] : [ref.projectPath])))].filter(
        (path) => !s.taskCacheByProject[path],
      ),
    ),
  );
  useEffect(() => {
    for (const path of unloaded) void loadTasks(path);
  }, [unloaded]);
  const asking = useAsking();
  const states = useTerminalStore(
    useShallow((s) =>
      items.map((item) =>
        'managed' in item ? taskState(s, item.managed, asking) : chatState(s, item.chat.chat, asking),
      ),
    ),
  );

  if (items.length === 0) return null;
  const rows = items.map((item, i) => (
    <Unfollowable key={item.key} subject={item.key} quiet={item.quiet}>
      {'managed' in item ? (
        <ManagedRow managed={item.managed} state={states[i]} quiet={item.quiet} />
      ) : (
        <ChatRow chat={item.chat} state={states[i]} quiet={item.quiet} />
      )}
    </Unfollowable>
  ));
  if (items.length === 1) {
    return (
      <div aria-label="Following" className="mx-4 mb-1.5 p-1 rounded-[11px] bg-ink/[0.04]">
        {rows}
      </div>
    );
  }
  return (
    <div aria-label="Following" className="mx-4 mb-1.5 p-1 rounded-[11px] bg-ink/[0.04]">
      <button
        type="button"
        aria-expanded={open}
        className="w-full h-7 flex items-center gap-2 pl-2 pr-2.5 rounded-[7px] text-[13px] text-left hover:bg-ink/5 transition-colors duration-100"
        style={{ color: 'color-mix(in srgb, var(--color-text-primary) 62%, transparent)' }}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="w-3.5 flex items-center justify-center shrink-0">
          <Icon
            name="caret-down"
            className={`w-3 h-3 text-text-tertiary transition-transform duration-150 ${open ? '' : '-rotate-90'}`}
          />
        </span>
        <span className="flex-1 min-w-0 truncate">{countLabel(items)}</span>
        {!open && <GroupMark state={mostUrgent(states.flatMap((state) => state ?? []))} />}
      </button>
      {open && rows}
    </div>
  );
}
