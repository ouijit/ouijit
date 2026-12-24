import { AskNodeView } from '../waiting/AskView';
import { formatSpan, useNow } from './elapsed';
import { memo, useState, type ReactNode } from 'react';
import { FadeLine } from '../ui/FadeLine';
import { Icon } from '../terminal/Icon';
import { LoneBubble, Tile } from '../sidebar/ChatBubble';
import { Markdown } from '../issues/Markdown';
import { ChatMarkdown } from './ChatMarkdown';
import { terminalInstances } from '../terminal/terminalRegistry';
import { ChatRequestView, stepTitle } from './ChatRequest';
import type {
  ChatNode,
  FileChange,
  NodeStatus,
  NoticeNode,
  PlanNode,
  ToolCallNode,
  ToolKind,
  UserMessageNode,
} from '../../chat/model';
import { relativeToCard } from './cardPaths';
import { Tooltip } from '../ui/Tooltip';
import { MessageAttachments } from './MessageAttachments';
import { useIsHomeChat } from '../../stores/homeChatStore';
import { useTerminalStore } from '../../stores/terminalStore';
import { useChatStore } from '../../stores/chatStore';
import { draftFolder } from '../../chat/automationDraft';
import { AutomationDraftCard } from '../automations/AutomationDraftCard';
import { FoldBody } from '../ui/FoldBody';
import { taskOfKey } from '../../chat/preferences';

const TOOL_ICONS: Record<ToolKind, string> = {
  command: 'terminal',
  edit: 'pencil-simple',
  read: 'file-text',
  search: 'magnifying-glass',
  fetch: 'globe-simple',
  mcp: 'cube',
  subagent: 'flow-arrow',
  other: 'code',
};

/**
 * A row's state, in the slot its icon holds: the icon while all is well, and
 * in its place a spinner, a failure or a refusal. A finished fold is already
 * done, so a done row needs no mark of its own.
 */
function StateMark({ status, icon }: { status: NodeStatus; icon: string }) {
  const mark = (label: string, children: ReactNode) => (
    <span role="img" aria-label={label} className="w-3.5 h-3.5 flex items-center justify-center shrink-0">
      {children}
    </span>
  );
  switch (status) {
    case 'pending':
    case 'running':
      return mark(
        'Running',
        <span
          className="w-2.5 h-2.5 rounded-full border-[1.5px] border-ink/25 border-t-ink/70"
          style={{ animation: 'loading-dot-spin 0.8s linear infinite' }}
        />,
      );
    case 'failed':
      return mark('Failed', <Icon name="x" className="w-3.5 h-3.5 text-error" />);
    case 'declined':
      return mark('Declined', <Icon name="prohibit" className="w-3.5 h-3.5 text-text-tertiary" />);
    case 'interrupted':
      return mark('Stopped', <Icon name="prohibit" className="w-3.5 h-3.5 text-text-tertiary" />);
    case 'completed':
      return <Icon name={icon} className="w-3.5 h-3.5 shrink-0 text-text-tertiary" />;
  }
}

function diffLineClass(line: string): string {
  if (line.startsWith('+') && !line.startsWith('+++')) return 'text-[var(--color-diff-added)]';
  if (line.startsWith('-') && !line.startsWith('---')) return 'text-[var(--color-diff-removed)]';
  if (line.startsWith('@@')) return 'text-text-tertiary';
  return 'text-text-secondary';
}

function DiffBlock({ diff }: { diff: string }) {
  const lines = diff.split('\n').filter((line) => !line.startsWith('--- ') && !line.startsWith('+++ '));
  return (
    <pre className="font-mono text-[12px] leading-[1.45] overflow-x-auto max-h-80 rounded-[8px] bg-ink/[0.04] px-3 py-2">
      {lines.map((line, index) => (
        <div key={index} className={diffLineClass(line)}>
          {line || ' '}
        </div>
      ))}
    </pre>
  );
}

function fileCounts(file: FileChange): { added: number; removed: number } | null {
  if (!file.diff) return null;
  let added = 0;
  let removed = 0;
  for (const line of file.diff.split('\n')) {
    if (line.startsWith('+') && !line.startsWith('+++')) added++;
    else if (line.startsWith('-') && !line.startsWith('---')) removed++;
  }
  return { added, removed };
}

function openDiff(cardId: string): void {
  terminalInstances.get(cardId)?.setDiffPanelOpen(true);
}

/** Agents name files by absolute path; inside the card's own worktree the rest of the path says nothing. */
function ToolCallView({ node, cardId, children }: { node: ToolCallNode; cardId: string; children?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const hasDetail = Boolean(node.command || node.output || node.files.some((f) => f.diff) || children);
  return (
    <div className="text-sm">
      <button
        type="button"
        className="w-full flex items-center gap-2 py-1 text-left text-text-secondary hover:text-text-primary transition-colors duration-100 disabled:hover:text-text-secondary"
        onClick={() => setOpen((v) => !v)}
        disabled={!hasDetail}
        aria-expanded={open}
      >
        <StateMark status={node.status} icon={TOOL_ICONS[node.tool]} />
        <FadeLine>{relativeToCard(node.title, cardId)}</FadeLine>
        <StepSpan node={node} />
        {node.files.map((file) => {
          const counts = fileCounts(file);
          return counts ? (
            <span key={file.path} className="font-mono text-[11px] shrink-0">
              <span className="text-[var(--color-diff-added)]">+{counts.added}</span>{' '}
              <span className="text-[var(--color-diff-removed)]">−{counts.removed}</span>
            </span>
          ) : null;
        })}
      </button>
      {!open && node.status === 'running' && node.output && (
        <pre className="ml-5 mb-1 font-mono text-[12px] leading-[1.45] text-text-tertiary whitespace-pre overflow-hidden rounded-[8px] bg-ink/[0.04] px-3 py-2">
          {lastLines(node.output, TAIL_LINES)}
        </pre>
      )}
      {open && (
        <div className="ml-5 mt-1 mb-2 flex flex-col gap-2">
          {node.command && node.command !== node.title && (
            <pre className="font-mono text-[12px] text-text-secondary whitespace-pre-wrap break-all">
              $ {node.command}
            </pre>
          )}
          {node.files.map(
            (file) =>
              file.diff && (
                <div key={file.path} className="flex flex-col gap-1">
                  <div className="flex items-center gap-2 text-[12px] text-text-tertiary">
                    <span className="font-mono overflow-hidden whitespace-nowrap">
                      {relativeToCard(file.path, cardId)}
                    </span>
                    <button
                      type="button"
                      className="ml-auto hover:text-text-primary transition-colors duration-100"
                      onClick={() => openDiff(cardId)}
                    >
                      Open diff
                    </button>
                  </div>
                  <DiffBlock diff={file.diff} />
                </div>
              ),
          )}
          {node.output && !node.files.some((f) => f.diff) && (
            <pre className="font-mono text-[12px] leading-[1.45] text-text-secondary whitespace-pre-wrap break-words max-h-72 overflow-y-auto rounded-[8px] bg-ink/[0.04] px-3 py-2">
              {node.output}
            </pre>
          )}
          {children && <div className="border-l border-separator pl-3 flex flex-col gap-1">{children}</div>}
        </div>
      )}
    </div>
  );
}

/** The mark for how background work ended, here and in the bar. */
export function EndedMark({ status }: { status: NonNullable<NoticeNode['ended']>['status'] }) {
  const name = status === 'failed' ? 'x' : status === 'stopped' ? 'prohibit' : 'check';
  return (
    <Icon name={name} className={`w-3.5 h-3.5 shrink-0 ${status === 'failed' ? 'text-error' : 'text-text-tertiary'}`} />
  );
}

/** Background work that ended, where it ended: its mark says how, so the line is only its name and time. */
function EndedLine({ ended, text }: { ended: NonNullable<NoticeNode['ended']>; text: string }) {
  return (
    <div className="chat-said-in flex items-center gap-2 text-[13px] text-text-tertiary">
      <EndedMark status={ended.status} />
      <FadeLine>{text}</FadeLine>
      <Span ms={ended.ms} />
    </div>
  );
}

/** Every step under a node, depth first, for a subagent's count and its latest step. */
function stepsUnder(id: string, children: NodeContext['children']): ChatNode[] {
  return (children.get(id) ?? []).flatMap((child) => [
    ...(child.kind === 'tool_call' ? [child] : []),
    ...stepsUnder(child.id, children),
  ]);
}

/**
 * One line however much a subagent does, so a turn that fans out to many of
 * them stays readable: its latest step while it runs, and the rest on click.
 */
function SubagentView({
  title,
  status,
  node,
  steps,
  output,
  cardId,
  children,
}: {
  title: string;
  status: NodeStatus;
  node: ChatNode;
  steps: ChatNode[];
  output?: string;
  cardId: string;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const latest = steps.at(-1);
  const running = status === 'running' || status === 'pending';
  const now = useNow(running);
  const end = running ? now : subagentEnd(node, steps);
  return (
    <div className="text-sm">
      <button
        type="button"
        className="w-full flex items-center gap-2 py-1 text-left text-text-secondary hover:text-text-primary transition-colors duration-100"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
      >
        <StateMark status={status} icon="flow-arrow" />
        <FadeLine>{title}</FadeLine>
        <Span ms={end === undefined ? undefined : end - node.createdAt} className="text-text-tertiary" />
        {steps.length > 0 && (
          <span className="shrink-0 text-[12px] text-text-tertiary tabular-nums">
            {steps.length} {steps.length === 1 ? 'step' : 'steps'}
          </span>
        )}
        {running && latest && 'title' in latest && (
          <FadeLine className="flex-1 basis-0 text-text-tertiary">{relativeToCard(latest.title, cardId)}</FadeLine>
        )}
      </button>
      {open && (
        <div className="ml-5 mt-1 mb-2 border-l border-separator pl-3 flex flex-col gap-1">
          {children}
          {output && (
            <pre className="font-mono text-[12px] leading-[1.45] text-text-secondary whitespace-pre-wrap break-words max-h-72 overflow-y-auto rounded-[8px] bg-ink/[0.04] px-3 py-2">
              {output}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * A subagent node carries no end of its own, and a call that launched one in
 * the background ends long before it does, so the last step to end stands in.
 */
function subagentEnd(node: ChatNode, steps: ChatNode[]): number | undefined {
  const ends = [node, ...steps].flatMap((n) => (n.kind === 'tool_call' && n.endedAt !== undefined ? [n.endedAt] : []));
  return ends.length > 0 ? Math.max(...ends) : undefined;
}

function isSubagent(node: ChatNode): boolean {
  return node.kind === 'subagent' || (node.kind === 'tool_call' && node.tool === 'subagent');
}

/** A subagent run in the background outlives the call that launched it, so its own status wins. */
function subagentStatus(node: ChatNode, context: NodeContext): NodeStatus {
  if (node.kind === 'subagent') return node.status;
  const status = (node as ToolCallNode).status;
  if (status === 'failed' || status === 'declined' || status === 'interrupted') return status;
  const inner = context.children.get(node.id)?.find((child) => child.kind === 'subagent');
  return inner?.status ?? status;
}

const GROUP_FROM = 3;

/** Subagents launched together, as one line of counts until opened. */
function SubagentGroup({ nodes, context }: { nodes: ChatNode[]; context: NodeContext }) {
  const [open, setOpen] = useState(false);
  const statuses = nodes.map((node) => subagentStatus(node, context));
  const running = statuses.filter((s) => s === 'running' || s === 'pending').length;
  const failed = statuses.filter((s) => s === 'failed').length;
  const done = statuses.filter((s) => s === 'completed').length;
  const stopped = nodes.length - running - failed - done;
  const counts = [
    running && `${running} running`,
    done && `${done} done`,
    failed && `${failed} failed`,
    stopped && `${stopped} stopped`,
  ].filter(Boolean);
  const overall: NodeStatus = running ? 'running' : failed ? 'failed' : stopped && !done ? 'interrupted' : 'completed';
  return (
    <div className="text-sm">
      <button
        type="button"
        className="w-full flex items-center gap-2 py-1 text-left text-text-secondary hover:text-text-primary transition-colors duration-100"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
      >
        <StateMark status={overall} icon="flow-arrow" />
        <span className="shrink-0">{nodes.length} subagents</span>
        <FadeLine className={`flex-1 ${failed ? 'text-error' : 'text-text-tertiary'}`}>{counts.join(' · ')}</FadeLine>
      </button>
      {open && (
        <div className="ml-5 mt-1 mb-2 border-l border-separator pl-3 flex flex-col gap-1">
          {nodes.map((node) => (
            <ChatNodeView key={node.id} node={node} context={context} />
          ))}
        </div>
      )}
    </div>
  );
}

/** Claude sends a thought with no text unless the session asks for summaries; such a thought shows nothing. */
export function isEmptyThought(node: ChatNode): boolean {
  return node.kind === 'reasoning' && !node.text.trim();
}

/** A thought in the story's order, in the grey of work: often where the agent says what it is about to do. */
export function ThoughtLine({ text }: { text: string }) {
  return <div className="text-[13px] leading-relaxed text-text-tertiary whitespace-pre-wrap break-words">{text}</div>;
}

function count(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** What a stretch of work amounted to, in one line: what was run, read, changed and said. */
export function foldSummary(nodes: ChatNode[]): string {
  let commands = 0;
  let reads = 0;
  let searches = 0;
  let fetches = 0;
  let others = 0;
  let subagents = 0;
  let said = 0;
  let questions = 0;
  let approvals = 0;
  const edited = new Set<string>();
  for (const node of nodes) {
    if (node.kind === 'subagent') subagents++;
    if (node.kind === 'request' && node.request === 'questions') questions++;
    if (node.kind === 'request' && node.request === 'approval') approvals++;
    if (node.kind === 'assistant_message' && node.text.trim()) said++;
    if (node.kind !== 'tool_call') continue;
    switch (node.tool) {
      case 'command':
        commands++;
        break;
      case 'edit':
        if (node.files.length) node.files.forEach((file) => edited.add(file.path));
        else edited.add(node.id);
        break;
      case 'read':
        reads++;
        break;
      case 'search':
        searches++;
        break;
      case 'fetch':
        fetches++;
        break;
      case 'subagent':
        subagents++;
        break;
      default:
        others++;
    }
  }
  const parts = [
    commands && `ran ${count(commands, 'command')}`,
    edited.size && `edited ${count(edited.size, 'file')}`,
    reads && `read ${count(reads, 'file')}`,
    searches && count(searches, 'search', 'searches'),
    fetches && `fetched ${count(fetches, 'page')}`,
    subagents && count(subagents, 'subagent'),
    others && count(others, 'tool call'),
    questions && `answered ${count(questions, 'question')}`,
    approvals && `answered ${count(approvals, 'request')}`,
    said && `said ${count(said, 'thing')}`,
  ].filter((part): part is string => Boolean(part));
  if (parts.length === 0) return 'Thought';
  const line = parts.join(', ');
  return line[0].toUpperCase() + line.slice(1);
}

/** A duration placed right after the line it belongs to, " · 19s"; nothing under a second. */
/** How much of a running command's output shows under it before it is opened. */
const TAIL_LINES = 4;

function lastLines(text: string, count: number): string {
  return text.replace(/\s+$/, '').split('\n').slice(-count).join('\n');
}

/** The time now, a second at a time while `ticking`. */

/** How long a step took, or has taken so far. */
function StepSpan({ node }: { node: ToolCallNode }) {
  const running = node.status === 'running' || node.status === 'pending';
  const now = useNow(running);
  const end = running ? now : node.endedAt;
  return end === undefined ? null : <Span ms={end - node.createdAt} className="text-text-tertiary" />;
}

export function Span({ ms, className = '' }: { ms: number | undefined; className?: string }) {
  const span = ms === undefined ? '' : formatSpan(ms);
  // A flex item drops its leading space unless whitespace is kept; -ml-2 takes back the row's gap.
  return span ? (
    <span className={`shrink-0 -ml-2 tabular-nums whitespace-pre ${className}`}>{` · ${span}`}</span>
  ) : null;
}

/** A run of sibling nodes, with subagents launched together folded into a group. */
export function ChatNodeList({
  nodes,
  context,
  thoughtsAsText,
}: {
  nodes: ChatNode[];
  context: NodeContext;
  /** Inside an opened fold a thought is already behind a click, so it is not one more toggle. */
  thoughtsAsText?: boolean;
}) {
  const items: ReactNode[] = [];
  for (let i = 0; i < nodes.length;) {
    let end = i;
    const node = nodes[i];
    if (thoughtsAsText && node.kind === 'reasoning') {
      if (node.text.trim()) items.push(<ThoughtLine key={node.id} text={node.text.trim()} />);
      i++;
      continue;
    }
    while (end < nodes.length && isSubagent(nodes[end])) end++;
    if (end - i >= GROUP_FROM) {
      items.push(<SubagentGroup key={nodes[i].id} nodes={nodes.slice(i, end)} context={context} />);
      i = end;
    } else {
      items.push(<ChatNodeView key={nodes[i].id} node={nodes[i]} context={context} />);
      i++;
    }
  }
  return <>{items}</>;
}

function PlanView({ node }: { node: PlanNode }) {
  return (
    <div className="flex flex-col gap-1 text-sm">
      {node.proposal && <Markdown body={node.proposal} />}
      {node.entries.map((entry, index) => (
        <div key={index} className="flex items-start gap-2">
          <Icon
            name={
              entry.status === 'completed' ? 'check-circle' : entry.status === 'in_progress' ? 'circle-half' : 'circle'
            }
            className={`w-3.5 h-3.5 mt-[3px] shrink-0 ${entry.status === 'in_progress' ? 'text-accent' : 'text-text-tertiary'}`}
          />
          <span
            className={`min-w-0 break-words ${entry.status === 'completed' ? 'text-text-tertiary line-through' : 'text-text-primary'}`}
          >
            {entry.text}
          </span>
        </div>
      ))}
    </div>
  );
}

function ReasoningView({ text, running, ms }: { text: string; running: boolean; ms: number | undefined }) {
  const [open, setOpen] = useState(false);
  if (!text) return null;
  return (
    <div className="text-sm">
      <button
        type="button"
        className="flex items-center gap-2 py-1 text-text-tertiary hover:text-text-secondary transition-colors duration-100"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
      >
        <Icon name="brain" className="w-3.5 h-3.5" />
        <span>{running ? 'Thinking' : 'Thought'}</span>
        {!running && <Span ms={ms} />}
        <Icon name={open ? 'caret-down' : 'caret-right'} className="w-3 h-3" />
      </button>
      {open && <div className="ml-5 whitespace-pre-wrap text-text-tertiary text-[13px] leading-relaxed">{text}</div>}
    </div>
  );
}

function MessageAction({ icon, label, onClick }: { icon: string; label: string; onClick: () => void }) {
  return (
    <Tooltip text={label} placement="bottom" delay={600}>
      <button
        type="button"
        aria-label={label}
        className="w-[22px] h-[22px] flex items-center justify-center text-text-tertiary hover:text-text-primary transition-colors duration-100"
        onClick={onClick}
      >
        <Icon name={icon} className="w-3.5 h-3.5" />
      </button>
    </Tooltip>
  );
}

/** Copies text, and says so for a moment where its icon was. */
export function CopyAction({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <MessageAction
      icon={copied ? 'check' : 'copy'}
      label={copied ? 'Copied' : 'Copy'}
      onClick={() =>
        void navigator.clipboard.writeText(text).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1200);
        })
      }
    />
  );
}

interface Sender {
  icon: ReactNode;
  task?: number;
}

/**
 * How a line shows who it is from or about: a task's key, one of Chat's
 * conversations, or a chat or terminal by id. Null for one this window
 * knows nothing of.
 */
function useSender(subject: string | undefined): Sender | null {
  const task = subject ? taskOfKey(subject) : null;
  const id = task ? '' : (subject ?? '');
  const home = useIsHomeChat(id);
  const taskChat = useChatStore((s) =>
    task
      ? Object.values(s.sessions).some(
          ({ info }) => info.projectPath === task.projectPath && info.taskId === task.taskNumber,
        )
      : false,
  );
  const chat = useChatStore((s) => (id ? s.sessions[id]?.info : undefined));
  const display = useTerminalStore((s) => (id ? s.displayStates[id] : undefined));
  if (task) return { icon: <Tile projectPath={task.projectPath} chat={taskChat} />, task: task.taskNumber };
  if (!id) return null;
  if (home) return { icon: <LoneBubble /> };
  const projectPath = chat?.projectPath ?? display?.projectPath;
  if (projectPath === undefined) return null;
  return {
    icon: <Tile projectPath={projectPath} chat={Boolean(chat)} />,
    task: chat?.taskId ?? display?.taskId ?? undefined,
  };
}

/**
 * A message between agents, or Ouijit's news, as one quiet line: who it is
 * from or about, and what it says first. Opened, the rest shows in a fold.
 */
export function SenderLine({
  subject,
  line,
  who,
  rest,
}: {
  subject?: string;
  line: string;
  /** The name `line` opens with, left to the icon where there is one. */
  who?: string;
  rest?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const sender = useSender(subject);
  const expanded = open && Boolean(rest);
  const shown = sender && who && line.startsWith(`${who} `) ? capitalized(line.slice(who.length + 1)) : line;
  return (
    <div className="min-w-0 flex flex-col">
      <button
        type="button"
        title={who}
        className={`w-full min-w-0 min-h-[22px] flex ${expanded ? 'items-start' : 'items-center'} gap-2 text-left text-[13px] text-text-tertiary enabled:hover:text-text-primary transition-colors duration-100`}
        onClick={() => setOpen(!open)}
        disabled={!rest}
        aria-expanded={rest ? expanded : undefined}
      >
        <span className="h-[22px] flex items-center gap-2 shrink-0">
          {rest ? (
            <Icon name={expanded ? 'caret-down' : 'caret-right'} className="w-3 h-3 shrink-0" />
          ) : (
            <span className="w-3" />
          )}
          {sender?.icon}
          {sender?.task != null && <span className="tabular-nums">T-{sender.task}</span>}
        </span>
        {expanded ? <span className="min-w-0 flex-1 py-0.5 break-words">{shown}</span> : <FadeLine>{shown}</FadeLine>}
      </button>
      {expanded && <FoldBody className="pl-5 pb-2">{rest}</FoldBody>}
    </div>
  );
}

const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

function FromLine({ node }: { node: UserMessageNode }) {
  const [line, ...more] = node.text.trim().split('\n');
  const text = more.join('\n').trim();
  const rest = (text || node.attachments.length > 0) && (
    <>
      {node.attachments.length > 0 && <MessageAttachments attachments={node.attachments} />}
      {text && (
        <div className="text-sm text-text-secondary leading-relaxed whitespace-pre-wrap break-words">{text}</div>
      )}
    </>
  );
  return <SenderLine subject={node.from} line={line.replace(/\*\*|`/g, '')} rest={rest || undefined} />;
}

function UserMessageView({ node, waiting, onEdit }: { node: UserMessageNode; waiting?: boolean; onEdit?: () => void }) {
  if (node.wake) {
    return <div className="text-[13px] text-text-tertiary whitespace-pre-wrap break-words">{node.text}</div>;
  }
  if (node.from) return <FromLine node={node} />;
  return (
    <div className="group/user flex flex-col items-end">
      {node.attachments.length > 0 && (
        <div className={`max-w-[85%] flex flex-col items-end gap-1.5 ${node.text ? 'mb-1.5' : ''}`}>
          <MessageAttachments attachments={node.attachments} />
        </div>
      )}
      {node.text && (
        <Tooltip
          text={waiting && 'Waiting for the current step'}
          placement="left"
          referenceClassName={`max-w-[85%] rounded-[12px] px-3 py-2 text-sm whitespace-pre-wrap break-words ${
            waiting
              ? 'outline-dashed outline-1 -outline-offset-1 outline-ink/25 text-text-secondary'
              : 'bg-ink/[0.07] text-text-primary'
          }`}
        >
          {node.text}
        </Tooltip>
      )}
      <div className="mt-1 -mb-3.5 -mr-1 flex items-center gap-2 h-[22px] text-[11px] text-text-tertiary">
        {node.delivery === 'queued' && <span>Queued</span>}
        {node.delivery === 'steer' && !waiting && <span>Sent mid-turn</span>}
        <span className="flex items-center opacity-0 group-hover/user:opacity-100 focus-within:opacity-100 transition-opacity duration-100">
          <CopyAction text={node.text} />
          {onEdit && <MessageAction icon="pencil-simple" label="Edit" onClick={onEdit} />}
        </span>
      </div>
    </div>
  );
}

export interface NodeContext {
  cardId: string;
  children: Map<string | null, ChatNode[]>;
  /** Whether a sent message can be edited: the agent rewinds, and is not in a turn. */
  canEdit: boolean;
  onEdit: (node: UserMessageNode) => void;
  /** The sent message being edited: it and what follows go once the edit is sent. */
  editingFrom?: string;
  /** Background tasks the bar is showing, whose endings wait until it lets them go. */
  inBar?: ReadonlySet<string>;
  /** Whether the chat is at its latest, following what arrives, rather than scrolled up. */
  atBottom: () => boolean;
  /** Stops the chat following what arrives, bringing what the `opened` button showed into view. */
  leaveBottom: (opened?: Element) => void;
}

export const ChatNodeView = memo(function ChatNodeView({
  node,
  context,
  waiting,
}: {
  node: ChatNode;
  context: NodeContext;
  /** A message sent mid-turn the agent has not read yet: it takes one in only between steps. */
  waiting?: boolean;
}) {
  const nested = context.children.get(node.id);
  const childViews = nested && <ChatNodeList nodes={nested} context={context} />;
  switch (node.kind) {
    case 'user_message':
      return (
        <UserMessageView
          node={node}
          waiting={waiting}
          onEdit={context.canEdit && node.parentId === null && !node.from ? () => context.onEdit(node) : undefined}
        />
      );
    case 'assistant_message':
      return node.text ? (
        <ChatMarkdown text={node.text} complete={node.status !== 'running'} images={node.images} />
      ) : null;
    case 'reasoning':
      return (
        <ReasoningView
          text={node.text}
          running={node.status === 'running'}
          ms={node.endedAt === undefined ? undefined : node.endedAt - node.createdAt}
        />
      );
    case 'tool_call':
      if (node.tool === 'subagent') {
        const inner = nested?.find((child) => child.kind === 'subagent');
        return (
          <SubagentView
            title={inner?.title ?? node.title}
            status={subagentStatus(node, context)}
            node={node}
            steps={stepsUnder(node.id, context.children)}
            output={node.output}
            cardId={context.cardId}
          >
            {nested
              ?.filter((child) => child.kind !== 'subagent')
              .map((child) => (
                <ChatNodeView key={child.id} node={child} context={context} />
              ))}
          </SubagentView>
        );
      }
      {
        const folder = draftFolder(node);
        if (folder) return <AutomationDraftCard folder={folder} />;
      }
      return (
        <ToolCallView node={node} cardId={context.cardId}>
          {childViews}
        </ToolCallView>
      );
    case 'subagent':
      return (
        <SubagentView
          title={node.title}
          status={node.status}
          node={node}
          steps={stepsUnder(node.id, context.children)}
          cardId={context.cardId}
        >
          {childViews}
        </SubagentView>
      );
    case 'plan':
      return <PlanView node={node} />;
    case 'request': {
      const call = [...context.children.values()]
        .flat()
        .find((other): other is ToolCallNode => other.kind === 'tool_call' && other.id === node.toolCallId);
      return (
        <ChatRequestView
          node={node}
          cardId={context.cardId}
          command={call?.tool === 'command' ? call.command : undefined}
          step={call ? stepTitle(call) : undefined}
        />
      );
    }
    case 'notice':
      if (node.ended) return <EndedLine ended={node.ended} text={node.text} />;
      return (
        <div
          className={`text-[13px] break-words ${node.level === 'error' ? 'text-error' : node.level === 'warning' ? 'text-text-secondary' : 'text-text-tertiary'}`}
        >
          {node.text}
        </div>
      );
    case 'compaction':
      return <div className="text-[13px] text-text-tertiary">Context compacted</div>;
    case 'ask':
      return <AskNodeView node={node} cardId={context.cardId} />;
  }
});
