import { useState, type ReactNode } from 'react';
import { FadeLine } from '../ui/FadeLine';
import { Icon } from '../terminal/Icon';
import { StatusDot } from '../terminal/StatusDot';
import { ChatMarkdown } from './ChatMarkdown';
import { EndedLine, MessageAction, NoticeLine, Span, ToolStepRow, UserMessageView, foldSummary } from './ChatNodes';
import { RequestCard, SettledLine, firstLine } from './ChatRequest';
import { closeOpenMarkup, useReveal } from './useReveal';
import { AskLine } from './Waiting';
import type { ChatFixtureNode, ChatStep, WakeNote } from './types';

type NodeOf<K extends ChatFixtureNode['kind']> = Extract<ChatFixtureNode, { kind: K }>;

/** The work between two things said as one line; `live`, the line saying what a running turn is on. */
export function WorkFold({
  steps = [],
  summary,
  ms,
  said,
  open: initiallyOpen = false,
  live,
}: {
  steps?: ChatStep[];
  summary?: string;
  ms?: number;
  said?: number;
  open?: boolean;
  live?: { phrase: string; stopping?: boolean };
}) {
  const [open, setOpen] = useState(initiallyOpen);
  const expandable = steps.length > 0;
  const expanded = open && expandable;
  const line = live ? (
    <>
      <span className="w-3 flex justify-center shrink-0">
        {!live.stopping && <StatusDot status="thinking" size={8} />}
      </span>
      <FadeLine>{live.stopping ? 'Stopping' : live.phrase}</FadeLine>
      <Span ms={ms} />
    </>
  ) : (
    <>
      <Icon name={expanded ? 'caret-down' : 'caret-right'} className="w-3 h-3 shrink-0" />
      <FadeLine>{summary ?? foldSummary(steps, said)}</FadeLine>
      <Span ms={ms} />
    </>
  );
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
          {line}
        </button>
      </div>
      {expanded && (
        <div className="pl-5 pb-2 flex flex-col">
          <div className="flex flex-col gap-2">
            {steps.map((step, index) => (
              <ToolStepRow key={index} step={step} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function RequestLine({ note }: { note: Extract<WakeNote, { kind: 'request' }> }) {
  return (
    <SettledLine
      summary={
        note.step
          ? `${note.name}: ${note.step}`
          : note.command
            ? `${note.name} wants to run ${firstLine(note.command)}`
            : (note.text ?? '')
      }
      label={note.label}
      command={note.command}
    />
  );
}

/** What woke Chat: what the user did as a line each, a worker's request as a line of its own, the rest one caption. */
export function WakeOpener({ text, notes }: { text?: string; notes?: WakeNote[] }) {
  if (!notes) {
    return <div className="mb-2 text-[13px] text-text-tertiary whitespace-pre-wrap break-words">{text}</div>;
  }
  const events = notes.flatMap((n) => (n.kind === 'event' ? [n.text] : []));
  return (
    <div className="min-w-0 flex flex-col gap-1 mb-2">
      {notes.map((n, index) => {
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
        if (n.kind === 'request') return <RequestLine key={index} note={n} />;
        return null;
      })}
      {events.length > 0 && <div className="text-[12px] text-text-tertiary break-words">{events.join(' · ')}</div>}
    </div>
  );
}

function RoutineApprovals({ node }: { node: NodeOf<'approvals'> }) {
  const [open, setOpen] = useState(node.open ?? false);
  return (
    <div className="min-w-0 flex flex-col">
      <button
        type="button"
        className="w-full min-w-0 min-h-[22px] flex items-center gap-2 text-left text-[13px] text-text-tertiary hover:text-text-primary transition-colors duration-100"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
      >
        <Icon name={open ? 'caret-down' : 'caret-right'} className="w-3 h-3 shrink-0" />
        <FadeLine className="flex-1">{node.summary}</FadeLine>
      </button>
      {open && (
        <div className="pl-5 min-w-0 flex flex-col">
          {node.lines?.map((line, index) => (
            <SettledLine key={index} summary={line.summary} label={line.label} />
          ))}
        </div>
      )}
    </div>
  );
}

function Said({ node }: { node: NodeOf<'said'> }) {
  const streamed = useReveal(node.text, Boolean(node.stream));
  const text = node.revealedChars !== undefined ? node.text.slice(0, node.revealedChars) : streamed;
  const done = text.length >= node.text.length;
  return (
    <div className="chat-said-in">
      <ChatMarkdown text={done ? text : closeOpenMarkup(text)} />
    </div>
  );
}

function view(node: ChatFixtureNode): ReactNode {
  switch (node.kind) {
    case 'user':
      return (
        <UserMessageView
          key={node.id}
          text={node.text}
          from={node.from}
          delivery={node.delivery}
          waiting={node.waiting}
        />
      );
    case 'said':
      return <Said key={node.id} node={node} />;
    case 'work':
      return (
        <WorkFold
          key={node.id}
          steps={node.steps}
          summary={node.summary}
          ms={node.ms}
          said={node.said}
          open={node.open}
        />
      );
    case 'working':
      return (
        <WorkFold
          key={node.id}
          ms={node.ms}
          live={{ phrase: node.phrase ?? 'Thinking', stopping: node.stopping }}
        />
      );
    case 'ask':
      return (
        <AskLine
          key={node.id}
          command={node.command}
          phase={node.phase}
          waiting={node.waiting}
          url={node.url}
          shell={node.shell}
          ms={node.ms}
          output={node.output}
          exitCode={node.exitCode}
          open={node.open}
        />
      );
    case 'decision':
      return (
        <RequestCard
          key={node.id}
          title={node.title}
          command={node.command}
          detail={node.detail}
          options={node.options}
        />
      );
    case 'settled':
      return (
        <SettledLine
          key={node.id}
          summary={node.summary}
          label={node.label}
          command={node.command}
          detail={node.detail}
        />
      );
    case 'wake':
      return <WakeOpener key={node.id} text={node.text} notes={node.notes} />;
    case 'ended':
      return <EndedLine key={node.id} status={node.status} text={node.text} ms={node.ms} />;
    case 'notice':
      return <NoticeLine key={node.id} text={node.text} level={node.level} />;
    case 'approvals':
      return <RoutineApprovals key={node.id} node={node} />;
  }
}

const OPENERS: ChatFixtureNode['kind'][] = ['user', 'wake', 'approvals'];

function turnsOf(nodes: ChatFixtureNode[]): ChatFixtureNode[][] {
  const turns: ChatFixtureNode[][] = [];
  for (const node of nodes) {
    if (OPENERS.includes(node.kind) || turns.length === 0) turns.push([node]);
    else turns[turns.length - 1].push(node);
  }
  return turns;
}

function ReplyActions({ last }: { last: boolean }) {
  const actions = (
    <div className="-ml-1 flex items-center h-[22px] opacity-0 group-hover/turn:opacity-100 focus-within:opacity-100 transition-opacity duration-100">
      <MessageAction icon="copy" label="Copy" />
    </div>
  );
  return last ? (
    <div className="relative h-0 -mt-3">
      <div className="absolute inset-x-0 top-1">{actions}</div>
    </div>
  ) : (
    <div className="-my-3">{actions}</div>
  );
}

/**
 * A transcript a turn at a time, from fixture nodes in the order they were
 * said. A turn still running (one with a `working` node, or text streaming)
 * has no copy action under its reply, as in the app.
 */
export function ChatTurns({ nodes }: { nodes: ChatFixtureNode[] }) {
  return (
    <div className="chat-turns min-w-0 flex flex-col gap-[22px]">
      {turnsOf(nodes).map((turn, index) => {
        const opener = turn[0];
        const running = turn.some(
          (node) =>
            node.kind === 'working' ||
            (node.kind === 'said' &&
              (node.stream || (node.revealedChars !== undefined && node.revealedChars < node.text.length))),
        );
        const items: ReactNode[] = [];
        let afterReply = -1;
        for (const node of turn) {
          items.push(view(node));
          if (node.kind === 'said') afterReply = items.length;
        }
        if (afterReply !== -1 && !running) {
          items.splice(afterReply, 0, <ReplyActions key="reply-actions" last={afterReply === items.length} />);
        }
        const className = `group/turn min-w-0 flex flex-col gap-3 ${opener.kind === 'user' ? 'mt-3.5 first:mt-0' : ''}`;
        return (
          <div key={opener.id ?? index} className={className}>
            {items}
          </div>
        );
      })}
    </div>
  );
}
