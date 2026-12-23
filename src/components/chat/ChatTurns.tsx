import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { FadeLine } from '../ui/FadeLine';
import { closeOpenMarkup, revealed, useReveal } from './useReveal';
import { relativeToCard } from './cardPaths';
import { Icon } from '../terminal/Icon';
import { StatusGlyph } from '../terminal/StatusDot';
import { ChatMarkdown } from './ChatMarkdown';
import {
  ChatNodeList,
  ChatNodeView,
  CopyAction,
  Span,
  foldSummary,
  isEmptyThought,
  type NodeContext,
} from './ChatNodes';
import { useNow } from './elapsed';
import { SettledLine, allowed, approvedByChat, firstLine, settledLabel } from './ChatRequest';
import { ChatBackground, useBackgroundToggle, type BackgroundBar } from './ChatBackground';
import type {
  AskNode,
  AssistantMessageNode,
  ChatNode,
  ChatSessionInfo,
  NoticeNode,
  ToolCallNode,
  UserMessageNode,
  WakeNote,
  WakeRequest,
} from '../../chat/model';

const NO_BACKGROUND: BackgroundBar = {
  cardId: '',
  tasks: [],
  leaving: [],
  stopping: new Set(),
  stop: () => {},
  shown: new Set(),
};

type Piece =
  | { kind: 'work'; nodes: ChatNode[] }
  | { kind: 'said'; node: AssistantMessageNode }
  | { kind: 'endings'; nodes: NoticeNode[] }
  | { kind: 'line'; node: AskNode | NoticeNode };

interface Turn {
  opener: UserMessageNode | null;
  body: ChatNode[];
  /** Shown whatever the turn's state: what stops for the user. */
  kept: ChatNode[];
}

const KEPT: ChatNode['kind'][] = ['request', 'plan'];

function isEnding(node: ChatNode): node is NoticeNode {
  return node.kind === 'notice' && Boolean(node.ended);
}

/** How many nodes each turn holds, in order. */
export function turnSizes(nodes: ChatNode[]): number[] {
  return turnsOf(nodes).map((turn) => (turn.opener ? 1 : 0) + turn.body.length + turn.kept.length);
}

function turnsOf(nodes: ChatNode[]): Turn[] {
  const turns: Turn[] = [];
  const asks = new Set(nodes.flatMap((node) => (node.kind === 'ask' ? [node.askId] : [])));
  let current: Turn | null = null;
  for (const node of nodes) {
    if (node.kind === 'user_message') {
      const notes = node.notes?.filter((note) => !note.askId || !asks.has(note.askId));
      current = { opener: notes?.length === node.notes?.length ? node : { ...node, notes }, body: [], kept: [] };
      turns.push(current);
      continue;
    }
    if (node.kind === 'compaction') {
      turns.push({ opener: null, body: [], kept: [node] });
      current = null;
      continue;
    }
    if (!current) {
      current = { opener: null, body: [], kept: [] };
      turns.push(current);
    }
    // An allowed request leaves nothing to show: the step it gated is in the turn's work.
    if (node.kind === 'request' && allowed(node)) continue;
    // Settled otherwise, it is a step the turn took, folded with the rest; only one waiting stands apart.
    const settled = node.kind === 'request' && node.status !== 'pending';
    if (KEPT.includes(node.kind) && !settled && !isEnding(node)) current.kept.push(node);
    else if (!isEmptyThought(node)) current.body.push(node);
  }
  return turns;
}

function said(node: ChatNode): node is AssistantMessageNode {
  return node.kind === 'assistant_message' && node.text.trim() !== '';
}

/**
 * More than a remark on the way to the next step: a paragraph, a list, a
 * heading or code, or a few sentences. That is what the reader reads, so it
 * streams in where it was said; a remark only names the step.
 */
function substantial(text: string): boolean {
  const trimmed = text.trim();
  return trimmed.length > 220 || /\n\s*\n|\n\s*([-*]|\d+\.)\s|^#|```/m.test(trimmed);
}

/**
 * The turn as it reads: substantial messages where they were said, the work
 * between them folded to a line each, and a finished turn's last message kept
 * whatever its length.
 */
function piecesOf(body: ChatNode[], finished: boolean): Piece[] {
  const lastSaid = finished ? body.findLastIndex(said) : -1;
  const pieces: Piece[] = [];
  body.forEach((node, index) => {
    if (said(node) && (index === lastSaid || substantial(node.text))) {
      pieces.push({ kind: 'said', node });
      return;
    }
    if (node.kind === 'ask' || (node.kind === 'notice' && !isEnding(node))) {
      pieces.push({ kind: 'line', node });
      return;
    }
    const last = pieces.at(-1);
    // Unlike the turn's other notices, background work ending shows where it happened, not after the turn.
    if (isEnding(node)) {
      if (last?.kind === 'endings') last.nodes.push(node);
      else pieces.push({ kind: 'endings', nodes: [node] });
    } else if (last?.kind === 'work') last.nodes.push(node);
    else pieces.push({ kind: 'work', nodes: [node] });
  });
  return pieces;
}

function firstSentence(text: string): string {
  const sentence = text.trim().split(/(?<=[.!?])\s/)[0];
  return sentence;
}

/**
 * A step as the line names it: what the agent said it does, never a raw
 * command, and a file it reads or edits by name alone.
 */
function stepPhrase(node: ToolCallNode, cardId: string): string {
  if (node.tool === 'command' && (!node.title || node.title === node.command)) return 'Running a command';
  const title = relativeToCard(node.title, cardId).replace(/[.…]+$/, '');
  if (node.tool !== 'read' && node.tool !== 'edit') return title;
  return title.replace(/\S*\/(\S+)/g, (path, name: string) => (path.includes('://') ? path : name));
}

/** Longer than this, a remark is a paragraph's opening rather than a name for what is happening. */
const REMARK_CHARS = 60;

/**
 * What the agent is on now: the latest step, or a short remark it made on the
 * way to the next one. A thought is the agent's own working, too long to read
 * as a line and not meant as a report, so it is Thinking, as is a remark that
 * runs on. Something still streaming waits until it is whole.
 */
function doingNow(work: ChatNode[], cardId: string): { phrase: string; since: number } | null {
  for (let i = work.length - 1; i >= 0; i--) {
    const node = work[i];
    if (node.kind === 'tool_call') return { phrase: stepPhrase(node, cardId), since: node.createdAt };
    if (node.kind === 'reasoning') return { phrase: 'Thinking', since: node.createdAt };
    if (node.kind === 'assistant_message' && node.status !== 'running' && node.text.trim()) {
      const remark = firstSentence(node.text);
      return { phrase: remark.length <= REMARK_CHARS ? remark : 'Thinking', since: node.createdAt };
    }
  }
  return null;
}

/**
 * Each phrase stays up long enough to read before the next replaces it, at
 * about 250 words a minute plus a moment to notice it changed; ones in
 * between are skipped.
 */
const NOTICE_MS = 800;
const MS_PER_WORD = 240;
const MAX_HOLD_MS = 6000;

function holdFor(phrase: string): number {
  const words = phrase.trim().split(/\s+/).length;
  return Math.min(MAX_HOLD_MS, NOTICE_MS + words * MS_PER_WORD);
}

function useHeld(phrase: string): string {
  const [shown, setShown] = useState(phrase);
  const since = useRef(Date.now());
  useEffect(() => {
    if (phrase === shown) return;
    const wait = Math.max(0, holdFor(shown) - (Date.now() - since.current));
    const timer = setTimeout(() => {
      since.current = Date.now();
      setShown(phrase);
    }, wait);
    return () => clearTimeout(timer);
  }, [phrase, shown]);
  return shown;
}

/** What a turn still running is on: the phrase its line says, and when that began. */
interface Live {
  /** When the turn began, for the total an opened line shows. */
  started: number;
  stopping: boolean;
  /** Said in place of what the work shows. */
  what?: string;
  retrying?: ChatSessionInfo['retrying'];
}

function retryPhrase(retrying: NonNullable<ChatSessionInfo['retrying']>): string {
  return ['Retrying', retrying.reason.trim().split('\n')[0], retrying.attempt && `attempt ${retrying.attempt}`]
    .filter(Boolean)
    .join(' · ');
}

/**
 * The work between two things said, as one line. While the turn runs, the line
 * says what it is on now and for how long; opened, it keeps saying so, with the
 * turn's total, over every step so far, and stays open as the turn ends and it
 * becomes the fold, so nothing moves under the reader.
 */
function WorkFold({
  work,
  context,
  live,
  aside,
  under,
}: {
  work: ChatNode[];
  context: NodeContext;
  live?: Live;
  /** Beside the line: what runs in the background. */
  aside?: ReactNode;
  /** Under the line, above the steps: that background opened. */
  under?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const now = useNow(Boolean(live));
  const latest = useRef<{ phrase: string; since: number }>({ phrase: 'Thinking', since: live?.started ?? 0 });
  const doing =
    live &&
    (live.what
      ? { phrase: live.what, since: live.started }
      : live.retrying
        ? { phrase: retryPhrase(live.retrying), since: live.retrying.since }
        : doingNow(work, context.cardId));
  if (doing && doing.phrase !== latest.current.phrase) latest.current = doing;
  const held = useHeld(latest.current.phrase);
  const since = useRef(new Map<string, number>());
  since.current.set(latest.current.phrase, latest.current.since);
  const expandable = work.length > 0;
  const expanded = open && expandable;

  let summary: ReactNode;
  if (live) {
    summary = (
      <>
        <span className="w-3 flex justify-center shrink-0">
          {!live.stopping && (
            <StatusGlyph
              status="thinking"
              size={8}
              color={held.startsWith('Retrying · ') ? 'var(--color-ansi-yellow)' : undefined}
            />
          )}
        </span>
        <FadeLine>{live.stopping ? 'Stopping' : held}</FadeLine>
        <Span ms={expanded ? now - live.started : now - (since.current.get(held) ?? live.started)} />
      </>
    );
  } else {
    const end = Math.max(...work.map((n) => ('endedAt' in n && n.endedAt) || n.createdAt));
    summary = (
      <>
        <Icon name={expanded ? 'caret-down' : 'caret-right'} className="w-3 h-3 shrink-0" />
        <FadeLine>{foldSummary(work)}</FadeLine>
        <Span ms={end - work[0].createdAt} />
      </>
    );
  }

  return (
    <div className="flex flex-col">
      <div className="flex items-start gap-3" {...(live && { role: 'status', 'aria-label': 'Working' })}>
        <button
          type="button"
          className="flex-1 min-w-0 min-h-[22px] flex items-center gap-2 text-left text-[13px] text-text-tertiary enabled:hover:text-text-primary transition-colors duration-100"
          onClick={() => setOpen(!open)}
          disabled={!expandable}
          aria-expanded={expanded}
        >
          {summary}
        </button>
        {aside}
      </div>
      {under}
      {expanded && (
        <FoldBody live={Boolean(live)} context={context}>
          <ChatNodeList nodes={work} context={context} thoughtsAsText />
        </FoldBody>
      )}
    </div>
  );
}

/** How much more of an opened fold each step shows. */
const FOLD_STEP_PX = 480;
const FOLD_FADE_BELOW = 'linear-gradient(to bottom, black calc(100% - 64px), transparent)';
const FOLD_FADE_ABOVE = 'linear-gradient(to top, black calc(100% - 64px), transparent)';

function FoldStep({ className, onClick, children }: { className: string; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      className={`self-start text-[13px] text-text-tertiary hover:text-text-primary transition-colors duration-100 ${className}`}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

/**
 * An opened fold, shown a screenful at a time: from the newest step when
 * opened while the turn runs, from the first otherwise. Which one is kept for
 * as long as it is open, so the turn ending moves nothing.
 */
function FoldBody({ live, context, children }: { live: boolean; context: NodeContext; children: ReactNode }) {
  const [fromNewest] = useState(live);
  return fromNewest ? (
    <NewestSteps context={context}>{children}</NewestSteps>
  ) : (
    <StepsFromFirst>{children}</StepsFromFirst>
  );
}

function StepsFromFirst({ children }: { children: ReactNode }) {
  const [limit, setLimit] = useState(FOLD_STEP_PX);
  const [height, setHeight] = useState(0);
  const content = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = content.current;
    if (!element) return;
    const measure = () => setHeight(element.scrollHeight);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const clipped = height > limit;
  return (
    <div className="pl-5 pb-2 flex flex-col">
      <div
        className="overflow-hidden transition-[max-height] duration-300 ease-out"
        style={{
          maxHeight: limit,
          ...(clipped && { maskImage: FOLD_FADE_BELOW, WebkitMaskImage: FOLD_FADE_BELOW }),
        }}
      >
        <div ref={content} className="flex flex-col gap-2">
          {children}
        </div>
      </div>
      {clipped && (
        <FoldStep className="mt-1" onClick={() => setLimit(limit + FOLD_STEP_PX)}>
          Show more
        </FoldStep>
      )}
    </div>
  );
}

/** How much of the steps is above the last screenful of them. */
function aboveNewest(height: number): number {
  return Math.max(0, height - FOLD_STEP_PX);
}

/**
 * The last screenful, moving on as steps arrive. Once the reader scrolls the
 * chat up, opens a step or asks for earlier ones, where it starts is held, and
 * what arrives adds to its end instead of moving what they are reading.
 */
function NewestSteps({ context, children }: { context: NodeContext; children: ReactNode }) {
  const { atBottom, leaveBottom } = context;
  const [height, setHeight] = useState(0);
  /** How much is hidden above, once held; null while it follows. */
  const [heldAt, setHeldAt] = useState<number | null>(null);
  const content = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = content.current;
    if (!element) return;
    let before = element.scrollHeight;
    setHeight(before);
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      const newestBefore = aboveNewest(before);
      before = element.scrollHeight;
      // Before the browser paints, or what they are reading shows moved for a frame.
      flushSync(() => {
        setHeldAt((at) => {
          if (at === null && atBottom()) return null;
          const held = at ?? newestBefore;
          // Steps get shorter as the chat widens, and held where they were they could all be above the box.
          return before - held < FOLD_STEP_PX / 2 ? aboveNewest(before) : held;
        });
        setHeight(before);
      });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [atBottom]);
  const above = heldAt ?? aboveNewest(height);
  return (
    <div className="pl-5 pb-2 flex flex-col">
      {above > 0 && (
        <FoldStep
          className="mb-1"
          onClick={() => {
            leaveBottom();
            setHeldAt(Math.max(0, above - FOLD_STEP_PX));
          }}
        >
          Show earlier
        </FoldStep>
      )}
      <div
        className="overflow-hidden flex flex-col justify-end"
        style={{
          ...(heldAt === null && { maxHeight: FOLD_STEP_PX }),
          ...(above > 0 && { maskImage: FOLD_FADE_ABOVE, WebkitMaskImage: FOLD_FADE_ABOVE }),
        }}
        onClickCapture={(event) => {
          const button = (event.target as Element).closest('button');
          if (!button) return;
          leaveBottom(button);
          setHeldAt(above);
        }}
      >
        <div
          ref={content}
          className="shrink-0 flex flex-col gap-2"
          style={heldAt === null ? undefined : { marginTop: -heldAt }}
        >
          {children}
        </div>
      </div>
    </div>
  );
}

/** A worker's request as one line: who wants what, how it was settled, the request in full behind it. */
function RequestLine({ note, request }: { note: WakeNote; request: WakeRequest }) {
  return (
    <SettledLine
      summary={
        request.step
          ? `${request.name}: ${request.step}`
          : request.command
            ? `${request.name} wants to run ${firstLine(request.command)}`
            : note.text
      }
      label={settledLabel(request.node)}
      command={request.command}
      detail={[request.node.title, request.node.detail].filter(Boolean).join('\n\n')}
    />
  );
}

/** A wake, as what happened: what the user did as a line each, a worker's request as a line of its own, and the rest as one caption. */
function WakeOpener({ node }: { node: UserMessageNode }) {
  if (node.notes?.length === 0) return null;
  if (!node.notes) {
    return <div className="mb-2 text-[13px] text-text-tertiary whitespace-pre-wrap break-words">{node.text}</div>;
  }
  const events = node.notes.filter((n) => n.kind === 'event' && !n.request).map((n) => n.text);
  return (
    <div className="min-w-0 flex flex-col gap-1 mb-2">
      {node.notes.map((n, index) => {
        if (n.kind === 'decision' && n.command) {
          return <SettledLine key={index} summary={n.text} label={n.outcome ?? null} command={n.command} />;
        }
        if (n.kind === 'decision') {
          return (
            <div key={index} className="flex items-center gap-2 text-[13px] text-text-secondary">
              <Icon name="check" className="w-3.5 h-3.5 text-text-tertiary shrink-0" />
              <FadeLine>{n.text}</FadeLine>
            </div>
          );
        }
        if (!n.request) return null;
        return <RequestLine key={index} note={n} request={n.request} />;
      })}
      {events.length > 0 && <div className="text-[12px] text-text-tertiary break-words">{events.join(' · ')}</div>}
    </div>
  );
}

/**
 * A turn Chat spent approving what workers asked, with nothing to read: every
 * note a request it approved, nothing left waiting, and no more than remarks said.
 */
function routine(turn: Turn, running: boolean): boolean {
  const notes = turn.opener?.wake ? (turn.opener.notes ?? []) : [];
  return (
    !running &&
    notes.length > 0 &&
    turn.kept.every((node) => node.kind === 'request' && node.status !== 'pending') &&
    notes.every((note) => note.request && approvedByChat(note.request.node)) &&
    !turn.body.some((node) => node.kind === 'ask' || node.kind === 'notice' || (said(node) && substantial(node.text)))
  );
}

function approvalsSummary(requests: WakeRequest[]): string {
  const noun = requests.every((request) => request.command) ? 'command' : 'request';
  const names = [...new Set(requests.map((request) => request.name))];
  const whose = names.length <= 2 ? names.join(' and ') : `${names.length} tasks`;
  return `Approved ${requests.length} ${noun}${requests.length === 1 ? '' : 's'} for ${whose}`;
}

type RoutineRuns = (Turn[] | 'within' | null)[];

/** Turns of routine approvals in a row, as one line that opens to each. */
function RoutineApprovals({ turns }: { turns: Turn[] }) {
  const [open, setOpen] = useState(false);
  const notes = turns.flatMap((turn) => turn.opener?.notes ?? []);
  return (
    <div className="min-w-0 flex flex-col">
      <button
        type="button"
        className="w-full min-w-0 min-h-[22px] flex items-center gap-2 text-left text-[13px] text-text-tertiary hover:text-text-primary transition-colors duration-100"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
      >
        <Icon name={open ? 'caret-down' : 'caret-right'} className="w-3 h-3 shrink-0" />
        <FadeLine className="flex-1">{approvalsSummary(notes.map((note) => note.request!))}</FadeLine>
      </button>
      {open && (
        <div className="pl-5 min-w-0 flex flex-col">
          {notes.map((note, index) => (
            <RequestLine key={index} note={note} request={note.request!} />
          ))}
        </div>
      )}
    </div>
  );
}

function Said({ node, paced, onDone }: { node: AssistantMessageNode; paced: boolean; onDone: (id: string) => void }) {
  const text = useReveal(node.text, paced);
  const done = node.status !== 'running' && revealed(text, node.text);
  useEffect(() => {
    if (done) onDone(node.id);
  }, [done, node.id, onDone]);
  return (
    <div className="chat-said-in">
      <ChatMarkdown text={done ? text : closeOpenMarkup(text)} complete={done} />
    </div>
  );
}

interface Layout {
  turn: Turn;
  pieces: Piece[];
  /** The line saying what it is on, from the work after the last thing said; null when there is none to show. */
  doing: ChatNode[] | null;
}

function stillRunning(nodes: ChatNode[]): boolean {
  return nodes.some((node) => (node.kind === 'tool_call' || node.kind === 'subagent') && node.status === 'running');
}

/** `steered` is a turn a message sent mid-turn cut short: it went on after that message, so it has no last word here. */
function layoutOf(turn: Turn, running: boolean, steered: boolean): Layout {
  const pieces = piecesOf(turn.body, !running && !steered);
  if (!running) return { turn, pieces, doing: null };
  const tail = pieces.at(-1)?.kind === 'work' ? pieces.pop() : undefined;
  if (tail?.kind === 'work') return { turn, pieces, doing: tail.nodes };
  // Something being said shows itself happening; with nothing yet, the line says it is thinking.
  return { turn, pieces, doing: pieces.at(-1)?.kind === 'said' ? null : [] };
}

/**
 * A transcript a turn at a time. While a turn runs, a line says what it is
 * on, and what it says to the reader streams in where it is said; the steps
 * between fold to a line, and nothing shown is put away afterwards.
 *
 * What is said while it is open is revealed in order, one message at a time:
 * nothing after a message still being revealed shows until it has caught up,
 * so a later part never lands, or finishes, ahead of an earlier one.
 */
export function ChatTurns({
  nodes,
  context,
  busy,
  stopping = false,
  compacting = null,
  background,
  hidden = 0,
  retrying = null,
}: {
  nodes: ChatNode[];
  context: NodeContext;
  busy: boolean;
  /** Asked to stop: what is still being revealed shows whole at once, and the working line says so. */
  stopping?: boolean;
  /** When a compaction began: it is no turn of its own, so it has a working line of its own. */
  compacting?: number | null;
  /** What the agent left running in the background: beside the working line, or the last line once the turn is over. */
  background?: BackgroundBar;
  /** How many of the earliest turns to leave undrawn, until the reader scrolls up to them. */
  hidden?: number;
  retrying?: ChatSessionInfo['retrying'];
}) {
  const fromBackground = useBackgroundToggle(background ?? NO_BACKGROUND);
  // Whether each message is paced, decided the first time it is seen and kept:
  // only what first appears during a turn is arriving now. A conversation
  // opened, or its history re-sent as its agent resumes, shows whole.
  const pacedIds = useRef<Map<string, boolean> | null>(null);
  if (!pacedIds.current) {
    pacedIds.current = new Map(nodes.filter((n) => n.kind === 'assistant_message').map((n) => [n.id, false]));
  }
  // Only what arrives in front of the reader is paced, and leaving shows everything so far whole:
  // a hidden window gets no animation frames, so a reveal would otherwise sit waiting to be watched.
  const watched = useWatched();
  if (!watched) for (const id of pacedIds.current.keys()) pacedIds.current.set(id, false);
  const pacedFor = (id: string): boolean => {
    const known = pacedIds.current!.get(id);
    if (known !== undefined) return known;
    pacedIds.current!.set(id, busy && watched);
    return busy && watched;
  };
  const [revealedIds, setRevealedIds] = useState<ReadonlySet<string>>(() => new Set());
  const onDone = useCallback((id: string) => setRevealedIds((ids) => (ids.has(id) ? ids : new Set(ids).add(id))), []);
  // Decided as each message arrives, not when it is first drawn: one held
  // behind an earlier message is drawn later, maybe after the turn is over.
  for (const node of nodes) if (node.kind === 'assistant_message') pacedFor(node.id);
  const turns = turnsOf(nodes);
  const open = busy && !compacting;
  // Messages sent mid-turn the agent has not read: it takes one in only once the step it is on ends.
  let unread = 0;
  while (
    open &&
    unread < turns.length - 1 &&
    turns[turns.length - 1 - unread].opener?.delivery === 'steer' &&
    turns[turns.length - 1 - unread].body.length === 0
  ) {
    unread++;
  }
  const cutShort = turns.length - 1 - unread;
  const stepRunning = unread > 0 && stillRunning(turns[cutShort].body);
  const pending = (node: AssistantMessageNode) => !stopping && pacedFor(node.id) && !revealedIds.has(node.id);

  // Each run of routine turns shows as one line, from where it starts.
  let run: Turn[] | null = null;
  const runs: RoutineRuns = turns.map((turn, index) => {
    if (!routine(turn, open && index === turns.length - 1)) return (run = null);
    if (run) {
      run.push(turn);
      return 'within';
    }
    return (run = [turn]);
  });

  // A run of routine turns draws whole or not at all.
  let first = Math.min(hidden, turns.length);
  while (first > 0 && runs[first] === 'within') first--;

  const layouts = turns.map((turn, index) => {
    if (index < first) return null;
    const last = index === turns.length - 1;
    // The step the agent is on stays live above what waits for it; the waiting turn has nothing of its own to show.
    if (stepRunning && index === cutShort) return layoutOf(turn, true, true);
    if (stepRunning && index > cutShort) return { turn, pieces: [], doing: null };
    return layoutOf(turn, open && last, turns[index + 1]?.opener?.delivery === 'steer');
  });
  let held = false;
  // Notes of updates Chat said nothing to, carried into the next update's line.
  let carried: WakeNote[] = [];
  let working = false;
  const editedFrom = context.editingFrom ? turns.findIndex((turn) => turn.opener?.id === context.editingFrom) : -1;
  const shown = layouts.map((layout, index) => {
    if (!layout) return null;
    const { turn, pieces, doing } = layout;
    const key = turn.opener?.id ?? turn.body[0]?.id ?? turn.kept[0]?.id ?? `turn-${index}`;
    // A message of the user's starts a new exchange, and stands further off than a turn Chat began.
    const className = `group/turn min-w-0 flex flex-col gap-3 transition-opacity duration-150 ${turn.opener && !turn.opener.wake ? 'mt-3.5 first:mt-0' : ''} ${editedFrom !== -1 && index >= editedFrom ? 'opacity-40' : ''}`;
    const lineView = (node: AskNode | NoticeNode) => <ChatNodeView key={node.id} node={node} context={context} />;
    // An ask or a failure shows where it happened from the moment it does, even behind words still being revealed.
    const linesIn = (from: Piece[]) => from.flatMap((piece) => (piece.kind === 'line' ? [lineView(piece.node)] : []));
    // What the reader sent shows at once; only what the agent says waits its turn.
    if (held && (!turn.opener || turn.opener.wake)) {
      const lines = linesIn(pieces);
      return lines.length > 0 ? (
        <div key={key} className={className}>
          {lines}
        </div>
      ) : null;
    }
    const routineRun = runs[index];
    if (routineRun === 'within') return null;
    if (routineRun) return <RoutineApprovals key={turn.opener!.id} turns={routineRun} />;
    const next = turns[index + 1]?.opener;
    if (
      turn.opener?.notes?.length &&
      next?.wake &&
      next.notes?.length &&
      pieces.length === 0 &&
      !doing &&
      turn.kept.length === 0
    ) {
      carried = [...carried, ...turn.opener.notes];
      return null;
    }
    const opener =
      turn.opener?.wake && carried.length > 0
        ? { ...turn.opener, notes: [...carried, ...(turn.opener.notes ?? [])] }
        : turn.opener;
    carried = [];
    const items: ReactNode[] = [];
    if (opener) {
      items.push(
        opener.wake ? (
          <WakeOpener key={opener.id} node={opener} />
        ) : (
          <ChatNodeView key={opener.id} node={opener} context={context} waiting={index > turns.length - 1 - unread} />
        ),
      );
    }
    // Right after the last of what the agent said: a background task's ending can follow it in the turn.
    let afterReply = -1;
    for (const [at, piece] of pieces.entries()) {
      if (held) {
        items.push(...linesIn(pieces.slice(at)));
        break;
      }
      if (piece.kind === 'line') {
        items.push(lineView(piece.node));
        continue;
      }
      if (piece.kind === 'work') {
        items.push(<WorkFold key={piece.nodes[0].id} work={piece.nodes} context={context} />);
        continue;
      }
      if (piece.kind === 'endings') {
        const shown = piece.nodes.filter((node) => !context.inBar?.has(node.ended!.taskId));
        if (shown.length > 0) {
          items.push(
            <div key={shown[0].id} className="flex flex-col gap-1">
              {shown.map((node) => (
                <ChatNodeView key={node.id} node={node} context={context} />
              ))}
            </div>,
          );
        }
        continue;
      }
      const paced = !stopping && pacedFor(piece.node.id);
      items.push(<Said key={piece.node.id} node={piece.node} paced={paced} onDone={onDone} />);
      afterReply = items.length;
      if (pending(piece.node)) held = true;
    }
    if (!held) {
      // While the turn runs, what stands apart in it shows above the line saying what it is on.
      if (doing) for (const node of turn.kept) items.push(<ChatNodeView key={node.id} node={node} context={context} />);
      if (doing) {
        working = true;
        items.push(
          <WorkFold
            key={doing[0]?.id ?? 'doing'}
            work={doing}
            context={context}
            live={{ started: turn.opener?.createdAt ?? turn.body[0]?.createdAt ?? Date.now(), stopping, retrying }}
            aside={fromBackground.toggle}
            under={fromBackground.list}
          />,
        );
      }
      const reply = doing
        ? []
        : pieces.flatMap((piece) =>
            piece.kind === 'said' && piece.node.status !== 'running' ? [piece.node.text] : [],
          );
      if (reply.length > 0 && !(open && index === turns.length - 1)) {
        const actions = (
          <div className="-ml-1 flex items-center h-[22px] opacity-0 group-hover/turn:opacity-100 focus-within:opacity-100 transition-opacity duration-100">
            <CopyAction text={reply.join('\n\n')} />
          </div>
        );
        // Last in its turn, it hangs in the space between turns rather than adding to it; with more
        // of the turn below, it takes room of its own so it never sits over what follows.
        const last = afterReply === items.length && turn.kept.length === 0;
        items.splice(
          afterReply,
          0,
          last ? (
            <div key="reply-actions" className="relative h-0 -mt-3">
              <div className="absolute inset-x-0 top-1">{actions}</div>
            </div>
          ) : (
            <div key="reply-actions" className="-my-3">
              {actions}
            </div>
          ),
        );
      }
      if (!doing)
        for (const node of turn.kept) items.push(<ChatNodeView key={node.id} node={node} context={context} />);
    }
    if (items.length === 0) return null;
    return (
      <div key={key} className={className}>
        {items}
      </div>
    );
  });
  return (
    <div className="chat-turns min-w-0 flex flex-col gap-[22px]">
      {shown}
      {compacting && !held && (
        <WorkFold
          work={[]}
          context={context}
          live={{ started: compacting, stopping, what: 'Compacting' }}
          aside={fromBackground.toggle}
          under={fromBackground.list}
        />
      )}
      {!working && !compacting && !held && background && <ChatBackground bar={background} />}
    </div>
  );
}

const isWatched = () => document.visibilityState === 'visible';

function useWatched(): boolean {
  const [watched, setWatched] = useState(isWatched);
  useEffect(() => {
    const update = () => setWatched(isWatched());
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, []);
  return watched;
}
