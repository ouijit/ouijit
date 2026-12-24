import { useEffect, useMemo, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { Icon } from '../terminal/Icon';
import { DIM, GroupThinking, ItemRow, ROW, ROW_IDLE, useNow } from '../sidebar/SidebarRows';
import { Tile } from '../sidebar/ChatBubble';
import { focusTerminal, openTaskTerminal, reopenProjectChat } from '../navigation';
import { ContextMenu } from '../ui/ContextMenu';
import { useAppStore } from '../../stores/appStore';
import { useHomeChatStore } from '../../stores/homeChatStore';
import { useTerminalStore } from '../../stores/terminalStore';
import { loadCardChats, useChatStore } from '../../stores/chatStore';
import { loadTasks } from '../../stores/projectDataStore';
import { UNTITLED_CHAT, isUntitledChat, taskKey, type FollowedRef } from '../../chat/preferences';
import type { TaskWithWorkspace } from '../../types';

const NONE: FollowedRef[] = [];
const NO_IDS: string[] = [];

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

function ManagedRow({ managed, now, onMenu }: { managed: Managed; now: number; onMenu: (e: MouseEvent) => void }) {
  const { projectPath, task } = managed;
  const ptyIds = useTerminalStore(useShallow((s) => taskSessions(s, managed)));
  const open = () => {
    const [front] = taskSessions(useTerminalStore.getState(), managed);
    if (front) void focusTerminal(front, { projectPath });
    else void openTaskTerminal(projectPath, task);
  };
  return (
    <ItemRow
      projectPath={projectPath}
      ptyIds={ptyIds}
      title={task.name || `T-${task.taskNumber}`}
      lead={<Tile projectPath={projectPath} chat={false} />}
      onScreen={NO_IDS}
      now={now}
      onClick={open}
      onContextMenu={onMenu}
    />
  );
}

type FollowedChat = Extract<FollowedRef, { chat: string }>;

type Followed = { key: string; managed: Managed } | { key: string; chat: FollowedChat };

async function openChat({ chat: id, projectPath }: FollowedChat): Promise<void> {
  if (useTerminalStore.getState().displayStates[id]) return void focusTerminal(id, { projectPath });
  if (!useChatStore.getState().cardChats[projectPath]) await loadCardChats(projectPath);
  const summary = useChatStore.getState().cardChats[projectPath]?.find((chat) => chat.id === id);
  if (summary) await reopenProjectChat(projectPath, summary);
}

function ChatRow({ chat, now, onMenu }: { chat: FollowedChat; now: number; onMenu: (e: MouseEvent) => void }) {
  const open = useTerminalStore((s) => !!s.displayStates[chat.chat]);
  const shown = useTerminalStore((s) => s.displayStates[chat.chat]?.label);
  const label = shown || chat.label || UNTITLED_CHAT;
  return (
    <ItemRow
      projectPath={chat.projectPath}
      ptyIds={open ? [chat.chat] : NO_IDS}
      title={label}
      chat
      lead={<Tile projectPath={chat.projectPath} chat />}
      onScreen={NO_IDS}
      now={now}
      onClick={() => void openChat(chat)}
      onContextMenu={onMenu}
    />
  );
}

/** A row's menu, from a right-click or, as macOS has no key that fires contextmenu, Shift+F10 and the menu key. */
function Unfollowable({
  subject,
  children,
}: {
  subject: string;
  children: (openMenu: (e: MouseEvent) => void) => ReactNode;
}) {
  const [menu, setMenu] = useState<{ x: number; y: number; keyboard: boolean } | null>(null);
  const openMenu = (e: MouseEvent) => {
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
    <div onKeyDown={openMenuFromKey}>
      {children(openMenu)}
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          autoFocus={menu.keyboard}
          items={[{ label: 'Unfollow', icon: 'minus-circle', onClick: () => void window.api.chat.unfollow(subject) }]}
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  );
}

/** The composer's material, a step quieter: a dimmer surface, and its bevel without the inner glow. */
const TRAY =
  'relative glass-bevel mx-4 mb-1.5 p-1 rounded-[11px] border border-bezel [background:color-mix(in_srgb,var(--color-terminal-surface)_55%,var(--color-background))] [--bevel-cast:0_0_transparent]';

function countLabel(items: Followed[]): string {
  const tasks = items.filter((item) => 'managed' in item).length;
  if (tasks === items.length) return `${tasks} tasks`;
  if (tasks === 0) return `${items.length} chats`;
  return `${items.length} tasks and chats`;
}

/**
 * The tasks and chats a chat follows, as the sidebar shows them: each one's
 * state, a click away from its card, and unfollowed from its menu. A task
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
  const labels = useTerminalStore(
    useShallow((s) => refs.map((ref) => ('chat' in ref ? (s.displayStates[ref.chat]?.label ?? '') : ''))),
  );
  const items = useMemo(
    () =>
      refs.flatMap((ref, i): Followed[] => {
        if ('chat' in ref) return isUntitledChat(labels[i] || ref.label) ? [] : [{ key: ref.chat, chat: ref }];
        const task = found[i];
        return task && task.status !== 'done'
          ? [{ key: taskKey(ref.projectPath, task.taskNumber), managed: { projectPath: ref.projectPath, task } }]
          : [];
      }),
    [refs, found, labels],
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
  const ptyIds = useTerminalStore(
    useShallow((s) =>
      items.flatMap((item) =>
        'managed' in item ? taskSessions(s, item.managed) : s.displayStates[item.chat.chat] ? [item.chat.chat] : [],
      ),
    ),
  );
  const now = useNow();

  if (items.length === 0) return null;
  const rows = items.map((item) => (
    <Unfollowable key={item.key} subject={item.key}>
      {(onMenu) =>
        'managed' in item ? (
          <ManagedRow managed={item.managed} now={now} onMenu={onMenu} />
        ) : (
          <ChatRow chat={item.chat} now={now} onMenu={onMenu} />
        )
      }
    </Unfollowable>
  ));
  if (items.length === 1) {
    return (
      <div aria-label="Following" className={TRAY}>
        {rows}
      </div>
    );
  }
  return (
    <div aria-label="Following" className={TRAY}>
      <button
        type="button"
        aria-expanded={open}
        className={`${ROW} ${ROW_IDLE}`}
        style={{ color: DIM }}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="w-4 flex items-center justify-center shrink-0">
          <Icon
            name="caret-down"
            className={`w-3 h-3 text-text-tertiary transition-transform duration-150 ${open ? '' : '-rotate-90'}`}
          />
        </span>
        <span className="flex-1 min-w-0 truncate">{countLabel(items)}</span>
        {!open && <GroupThinking ptyIds={ptyIds} />}
      </button>
      {open && rows}
    </div>
  );
}
