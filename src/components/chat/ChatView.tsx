import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useChatStore } from '../../stores/chatStore';
import { useProjectStore } from '../../stores/projectStore';
import { terminalInstances } from '../terminal/terminalRegistry';
import { type NodeContext } from './ChatNodes';
import { ChatTurns, RevealHeld, turnSizes } from './ChatTurns';
import { useBackgroundBar } from './ChatBackground';
import { ChatComposer } from './ChatComposer';
import { sendHeldPrompt, wakeDormantChat } from './chatActions';
import { CHAT_AGENT_LABELS } from '../../chat/preferences';
import { restartHomeChat } from './homeChatActions';
import { useStickToBottom } from './useStickToBottom';
import { JumpToLatest } from './JumpToLatest';
import type { ChatBackgroundTask, ChatNode, ChatSessionInfo } from '../../chat/model';

const NO_TASKS: ChatBackgroundTask[] = [];
const NO_NODES: ChatNode[] = [];
/** A few screens of a conversation, whether its turns are long or short: what is drawn of it at once, and added as the reader scrolls up. */
const PAGE = { nodes: 250, turns: 30 };

function useSession(cardId: string) {
  const session = useChatStore((s) => s.sessions[cardId]);
  useEffect(() => {
    if (session) return;
    void window.api.chat.snapshot(cardId).then((snapshot) => {
      if (snapshot && !useChatStore.getState().sessions[cardId]) useChatStore.getState().adopt(snapshot);
    });
  }, [cardId, session]);
  return session;
}

function StatusLine({ info, cardId, quiet }: { info: ChatSessionInfo; cardId: string; quiet: boolean }) {
  const held = useChatStore((s) => s.setup[cardId]);
  if (held?.status === 'running') {
    return (
      <div className="text-[13px] text-text-tertiary">Running setup. The task goes to the agent once it succeeds.</div>
    );
  }
  if (held?.status === 'failed') {
    return (
      <div className="flex items-center gap-3 text-[13px] text-text-secondary">
        <span>Setup failed, so the task has not been sent.</span>
        <button type="button" className="btn-secondary btn-compact" onClick={() => void sendHeldPrompt(cardId)}>
          Send anyway
        </button>
      </div>
    );
  }
  switch (info.status) {
    case 'starting':
      // On the Chat page the composer is already there to type into; the agent takes what is sent once up.
      if (quiet) return null;
      return <div className="text-[13px] text-text-tertiary">Starting {CHAT_AGENT_LABELS[info.agent]}</div>;
    case 'error':
    case 'exited':
      return (
        <div className="flex items-start gap-3 text-[13px]">
          <span
            className={`flex-1 whitespace-pre-wrap ${info.status === 'error' ? 'text-error' : 'text-text-tertiary'}`}
          >
            {info.statusDetail ?? `${CHAT_AGENT_LABELS[info.agent]} stopped`}
          </span>
          <button type="button" className="btn-secondary btn-compact shrink-0" onClick={() => void restart(info)}>
            Restart
          </button>
        </div>
      );
    default:
      return null;
  }
}

async function restart(info: ChatSessionInfo): Promise<void> {
  if (info.role === 'home') return restartHomeChat();
  const cardId = info.id;
  const term = terminalInstances.get(cardId);
  if (!term) return;
  try {
    await window.api.chat.stop(cardId);
    const snapshot = await window.api.chat.start({
      id: cardId,
      agent: term.chatAgent ?? 'claude',
      projectPath: term.projectPath,
      cwd: term.worktreePath ?? term.projectPath,
      taskId: term.taskId,
      worktreePath: term.worktreePath,
      sandbox: term.sandbox,
    });
    useChatStore.getState().adopt(snapshot);
  } catch (error) {
    useProjectStore.getState().addToast(String(error), 'error');
  }
}

/** `page` sits on the window's own background, as the board does; `card` is the surface inside a terminal card. */
export function ChatView({
  cardId,
  surface = 'card',
  footer,
  aboveComposer,
}: {
  cardId: string;
  surface?: 'card' | 'page';
  /** After the transcript, as part of it: what the conversation waits on the user for. */
  footer?: ReactNode;
  /** Held above the composer, out of the transcript's scroll. */
  aboveComposer?: ReactNode;
}) {
  const session = useSession(cardId);
  useLayoutEffect(() => wakeDormantChat(cardId), [cardId]);
  const [held, setHeld] = useState(false);
  const nodes = session?.nodes;
  const lastSent = nodes?.findLast((node) => node.kind === 'user_message' && !node.wake)?.id;
  const root = useRef<HTMLDivElement>(null);

  const children = useMemo(() => {
    const map = new Map<string | null, ChatNode[]>();
    const ids = new Set(nodes?.map((node) => node.id));
    for (const node of nodes ?? []) {
      const parent = node.parentId && ids.has(node.parentId) ? node.parentId : null;
      const list = map.get(parent) ?? [];
      list.push(node);
      map.set(parent, list);
    }
    return map;
  }, [nodes]);
  const top = children.get(null) ?? NO_NODES;

  // A long conversation draws its latest turns, and earlier ones a page at a time as the reader scrolls up to
  // them. Where it starts stays put while they read further up, so nothing above them is taken away.
  const sizes = useMemo(() => turnSizes(top), [top]);
  const pageFrom = useCallback(
    (end: number) => {
      let start = end;
      for (let drawn = 0; start > 0 && drawn < PAGE.nodes && end - start < PAGE.turns;) drawn += sizes[--start];
      return start;
    },
    [sizes],
  );
  const latest = pageFrom(sizes.length);
  const [earlier, setEarlier] = useState<{ cardId: string; hidden: number } | null>(null);
  const hidden = earlier?.cardId === cardId ? Math.min(earlier.hidden, latest) : latest;
  const showEarlier = useCallback(() => {
    if (hidden === 0) return false;
    setEarlier({ cardId, hidden: pageFrom(hidden) });
    return true;
  }, [cardId, hidden, pageFrom]);
  const loaded = Boolean(session);
  const { ref, content, onScroll, away, toBottom, atBottom } = useStickToBottom(loaded, lastSent, showEarlier);
  useLayoutEffect(() => {
    if (!loaded) return;
    // At the bottom it moves on with the conversation, so one left open for hours stays as quick to draw.
    const next = earlier?.cardId !== cardId || (atBottom() && pageFrom(latest) >= hidden) ? latest : hidden;
    if (earlier?.cardId !== cardId || earlier.hidden !== next) setEarlier({ cardId, hidden: next });
  }, [loaded, earlier, cardId, atBottom, latest, hidden, pageFrom]);

  const setFocus = useCallback(
    (focus: (() => void) | null) => {
      // On its own page a conversation is what you came to type into.
      if (surface === 'page') {
        focus?.();
        return;
      }
      const term = terminalInstances.get(cardId);
      if (term) term.chatFocus = focus;
    },
    [cardId, surface],
  );

  const info = session?.info;
  const editing = useChatStore((s) => s.editing[cardId]);
  const bar = useBackgroundBar(cardId, info?.background ?? NO_TASKS, nodes ?? NO_NODES);
  const context: NodeContext = useMemo(
    () => ({
      cardId,
      children,
      canEdit: Boolean(info?.capabilities.rewind && info.status === 'idle'),
      inBar: bar.shown,
      onEdit: (node) => useChatStore.getState().startEdit(cardId, node),
      editingFrom: editing?.messageId,
    }),
    [cardId, children, info?.capabilities.rewind, info?.status, bar.shown, editing?.messageId],
  );

  if (!session || !info) {
    return <div className="flex-1 flex items-center justify-center text-sm text-text-tertiary">Loading chat</div>;
  }

  return (
    <div
      ref={root}
      className="flex-1 min-h-0 min-w-0 flex flex-col"
      style={{ background: surface === 'page' ? 'var(--color-background)' : 'var(--color-terminal-bg)' }}
    >
      {surface === 'page' && (
        <div className="pointer-events-none h-4 shrink-0 -mb-4 relative z-10" style={{ background: TOP_FADE }} />
      )}
      <div
        ref={ref}
        onScroll={onScroll}
        className="chat-scrollable flex-1 min-h-0 overflow-y-auto overflow-x-hidden [overflow-anchor:none]"
      >
        <div ref={content} className="mx-auto max-w-[52rem] min-w-0 px-6 pt-14 pb-12 flex flex-col gap-3">
          {surface === 'card' && top.length === 0 && info.status !== 'starting' && (
            <div className="text-sm text-text-tertiary">{CHAT_AGENT_LABELS[info.agent]} is ready.</div>
          )}
          <ChatTurns
            nodes={top}
            context={context}
            busy={info.status === 'running' || info.status === 'awaiting'}
            stopping={info.stopping === true}
            compacting={info.compacting}
            retrying={info.retrying}
            onHeld={setHeld}
            background={bar}
            hidden={hidden}
          />
          <StatusLine info={info} cardId={cardId} quiet={surface === 'page'} />
          <RevealHeld.Provider value={held}>{footer}</RevealHeld.Provider>
        </div>
      </div>
      {surface === 'page' && (
        <div
          className="pointer-events-none h-6 shrink-0 -mt-6 relative z-10"
          style={{ background: 'linear-gradient(to top, var(--color-background), transparent)' }}
        />
      )}
      <div className="relative mx-auto w-full max-w-[52rem]">
        <JumpToLatest away={away} onJump={toBottom} root={root} />
        {aboveComposer}
        <ChatComposer cardId={cardId} info={info} focusRef={setFocus} />
      </div>
    </div>
  );
}

const TOP_FADE = `linear-gradient(to bottom, ${[
  [100, 0],
  [74, 20],
  [45, 40],
  [22, 60],
  [7, 80],
  [0, 100],
]
  .map(([alpha, at]) => `color-mix(in srgb, var(--color-background) ${alpha}%, transparent) ${at}%`)
  .join(', ')})`;
