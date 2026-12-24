import { openAgentLogin } from '../machines/machineActions';
import { machineHostOf } from '../../stores/machineStore';
import { useUnavailable } from '../machines/machineState';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { readTranscript, useChatStore } from '../../stores/chatStore';
import { useProjectStore } from '../../stores/projectStore';
import { terminalInstances } from '../terminal/terminalRegistry';
import { type NodeContext } from './ChatNodes';
import { ChatTurns, turnSizes } from './ChatTurns';
import { ChatSessionContext } from './ChatMarkdown';
import { useBackgroundBar } from './ChatBackground';
import { ChatComposer } from './ChatComposer';
import { sendHeldPrompt, startCardChat, wakeDormantChat } from './chatActions';
import { CHAT_AGENT_LABELS } from '../../chat/preferences';
import { restartHomeChat } from './homeChatActions';
import { useStickToBottom } from './useStickToBottom';
import { ChatBlockedCard, chatBlocked } from './ChatBlocked';
import { JumpToLatest } from './JumpToLatest';
import { ManagedTasks } from './ManagedTasks';
import { WaitingArea } from '../waiting/WaitingArea';
import type { ChatBackgroundTask, ChatNode, ChatSessionInfo } from '../../chat/model';

const NO_TASKS: ChatBackgroundTask[] = [];
const NO_NODES: ChatNode[] = [];
/** A few screens of a conversation, whether its turns are long or short: what is drawn of it at once, and added as the reader scrolls up. */
const PAGE = { nodes: 250, turns: 30 };

/** The session once its transcript is in. */
function useSession(cardId: string) {
  const session = useChatStore((s) => s.sessions[cardId]);
  const read = !!session?.nodes;
  useEffect(() => {
    if (!read) void readTranscript(cardId);
  }, [cardId, read]);
  return read ? session : undefined;
}

function StatusLine({ info, cardId, quiet }: { info: ChatSessionInfo; cardId: string; quiet: boolean }) {
  const held = useChatStore((s) => s.setup[cardId]);
  if (held?.status === 'running') {
    return (
      <div className="text-[13px] text-text-tertiary">
        Running the {held.hookType} hook. Its message goes to the agent once it succeeds.
      </div>
    );
  }
  if (held?.status === 'failed') {
    return (
      <div className="flex items-center gap-3 text-[13px] text-text-secondary">
        <span>The {held.hookType} hook failed, so its message has not been sent.</span>
        <button type="button" className="btn-secondary btn-compact" onClick={() => void sendHeldPrompt(cardId)}>
          Send anyway
        </button>
      </div>
    );
  }
  if (chatBlocked(info)) return <ChatBlockedCard info={info} />;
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
      if (!info.agentLogin) return null;
      return (
        <div className="flex items-center gap-3 text-[13px] text-text-secondary">
          <span className="flex-1">
            {CHAT_AGENT_LABELS[info.agent]} is not logged in
            {machineHostOf(info.projectPath) ? ` on ${machineHostOf(info.projectPath)}` : ''}.
          </span>
          <AgentLoginButton info={info} />
        </div>
      );
  }
}

function AgentLoginButton({ info }: { info: ChatSessionInfo }) {
  const host = machineHostOf(info.projectPath);
  return (
    <button
      type="button"
      className="btn-secondary btn-compact shrink-0"
      onClick={() => void openAgentLogin(info.projectPath, CHAT_AGENT_LABELS[info.agent], info.agentLogin!)}
    >
      {host ? `Log in on ${host}` : 'Log in'}
    </button>
  );
}

async function restart(info: ChatSessionInfo): Promise<void> {
  if (info.role === 'home') return restartHomeChat();
  try {
    await window.api.chat.stop(info.id);
    await startCardChat(info.id);
  } catch (error) {
    useProjectStore.getState().addToast(String(error), 'error');
  }
}

/** `page` sits on the window's own background, as the board does; `card` is the surface inside a terminal card. */
export function ChatView({
  cardId,
  surface = 'card',
  readOnly = false,
  header,
}: {
  cardId: string;
  surface?: 'card' | 'page';
  /** An automation's run: read, and its requests answered, but nothing sent to it. */
  readOnly?: boolean;
  header?: ReactNode;
}) {
  const session = useSession(cardId);
  useLayoutEffect(() => {
    if (!readOnly) void wakeDormantChat(cardId);
  }, [cardId, readOnly]);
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
  const { ref, content, onScroll, away, toBottom, atBottom, leaveBottom } = useStickToBottom(
    loaded,
    lastSent,
    showEarlier,
  );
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
  const stale = useUnavailable(info?.projectPath);
  const editing = useChatStore((s) => s.editing[cardId]);
  const bar = useBackgroundBar(cardId, info?.background ?? NO_TASKS, nodes ?? NO_NODES);
  const context: NodeContext = useMemo(
    () => ({
      cardId,
      children,
      canEdit: Boolean(!readOnly && info?.capabilities.rewind && info.status === 'idle'),
      inBar: bar.shown,
      atBottom,
      leaveBottom,
      onEdit: (node) => useChatStore.getState().startEdit(cardId, node),
      editingFrom: editing?.messageId,
    }),
    [
      cardId,
      children,
      readOnly,
      info?.capabilities.rewind,
      info?.status,
      bar.shown,
      atBottom,
      leaveBottom,
      editing?.messageId,
    ],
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
        <div
          ref={content}
          className={`mx-auto max-w-[52rem] min-w-0 px-6 pt-14 pb-12 flex flex-col gap-3 ${stale ? 'opacity-55' : ''}`}
        >
          {header}
          {surface === 'card' && top.length === 0 && !['starting', 'error', 'exited'].includes(info.status) && (
            <div className="text-sm text-text-tertiary">{CHAT_AGENT_LABELS[info.agent]} is ready.</div>
          )}
          <ChatSessionContext.Provider value={cardId}>
            <ChatTurns
              nodes={top}
              context={context}
              busy={info.status === 'running' || info.status === 'awaiting'}
              stopping={info.stopping === true}
              compacting={info.compacting}
              retrying={info.retrying}
              background={bar}
              hidden={hidden}
            />
          </ChatSessionContext.Provider>
          {!readOnly && <StatusLine info={info} cardId={cardId} quiet={surface === 'page'} />}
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
        {!readOnly && (
          <>
            <ManagedTasks conversation={cardId} />
            <WaitingArea at={cardId} />
            <ChatComposer cardId={cardId} info={info} focusRef={setFocus} />
          </>
        )}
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
