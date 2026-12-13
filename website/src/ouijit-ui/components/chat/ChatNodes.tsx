import type { ReactNode } from 'react';
import { FadeLine } from '../ui/FadeLine';
import { Icon } from '../terminal/Icon';
import { formatSpan } from './elapsed';
import type { ChatSender, ChatStep, StepStatus, ToolKind } from './types';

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

function StateMark({ status, icon }: { status: StepStatus; icon: string }) {
  const mark = (label: string, children: ReactNode) => (
    <span role="img" aria-label={label} className="w-3.5 h-3.5 flex items-center justify-center shrink-0">
      {children}
    </span>
  );
  switch (status) {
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

/** A step in an opened fold. */
export function ToolStepRow({ step }: { step: ChatStep }) {
  return (
    <div className="text-sm">
      <button
        type="button"
        className="w-full flex items-center gap-2 py-1 text-left text-text-secondary hover:text-text-primary transition-colors duration-100 disabled:hover:text-text-secondary"
      >
        <StateMark status={step.status ?? 'completed'} icon={TOOL_ICONS[step.tool]} />
        <FadeLine>{step.title}</FadeLine>
        <Span ms={step.ms} className="text-text-tertiary" />
        {step.added !== undefined && (
          <span className="font-mono text-[11px] shrink-0">
            <span className="text-[var(--color-diff-added)]">+{step.added}</span>{' '}
            <span className="text-[var(--color-diff-removed)]">−{step.removed ?? 0}</span>
          </span>
        )}
      </button>
    </div>
  );
}

export function Span({ ms, className = '' }: { ms: number | undefined; className?: string }) {
  const span = ms === undefined ? '' : formatSpan(ms);
  return span ? (
    <span className={`shrink-0 -ml-2 tabular-nums whitespace-pre ${className}`}>{` · ${span}`}</span>
  ) : null;
}

function count(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** What a stretch of work amounted to, in one line, counted as the app counts it. */
export function foldSummary(steps: ChatStep[], said = 0): string {
  const tally = (tool: ToolKind) => steps.filter((step) => step.tool === tool).length;
  const others = steps.filter((step) => step.tool === 'mcp' || step.tool === 'other').length;
  const parts = [
    tally('command') && `ran ${count(tally('command'), 'command')}`,
    tally('edit') && `edited ${count(new Set(steps.filter((s) => s.tool === 'edit').map((s) => s.title)).size, 'file')}`,
    tally('read') && `read ${count(tally('read'), 'file')}`,
    tally('search') && count(tally('search'), 'search', 'searches'),
    tally('fetch') && `fetched ${count(tally('fetch'), 'page')}`,
    tally('subagent') && count(tally('subagent'), 'subagent'),
    others && count(others, 'tool call'),
    said && `said ${count(said, 'thing')}`,
  ].filter((part): part is string => Boolean(part));
  if (parts.length === 0) return 'Thought';
  const line = parts.join(', ');
  return line[0].toUpperCase() + line.slice(1);
}

export function MessageAction({ icon, label }: { icon: string; label: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      className="w-[22px] h-[22px] flex items-center justify-center text-text-tertiary hover:text-text-primary transition-colors duration-100"
    >
      <Icon name={icon} className="w-3.5 h-3.5" />
    </button>
  );
}

function SenderName({ from }: { from: ChatSender }) {
  return (
    <button
      type="button"
      className="mb-1 flex items-center gap-1.5 min-w-0 max-w-full text-[12px] text-text-secondary hover:text-text-primary transition-colors duration-100"
    >
      <Icon name={from.chat ? 'chat-circle' : 'terminal-window'} className="w-3.5 h-3.5 shrink-0 text-text-tertiary" />
      <span className="shrink-0">{from.name}</span>
      {from.detail && <span className="truncate text-text-tertiary">· {from.detail}</span>}
    </button>
  );
}

export function UserMessageView({
  text,
  from,
  delivery,
  waiting,
}: {
  text: string;
  from?: ChatSender;
  delivery?: 'queued' | 'steer';
  waiting?: boolean;
}) {
  return (
    <div className={`group/user flex flex-col ${from ? 'items-start' : 'items-end'}`}>
      {from && <SenderName from={from} />}
      <div
        className={`max-w-[85%] rounded-[12px] px-3 py-2 text-sm whitespace-pre-wrap break-words ${
          waiting
            ? 'outline-dashed outline-1 -outline-offset-1 outline-ink/25 text-text-secondary'
            : 'bg-ink/[0.07] text-text-primary'
        }`}
      >
        {text}
      </div>
      <div
        className={`mt-1 -mb-3.5 ${from ? '-ml-1' : '-mr-1'} flex items-center gap-2 h-[22px] text-[11px] text-text-tertiary`}
      >
        {delivery === 'queued' && <span>Queued</span>}
        {delivery === 'steer' && !waiting && <span>Sent mid-turn</span>}
        <span className="flex items-center opacity-0 group-hover/user:opacity-100 focus-within:opacity-100 transition-opacity duration-100">
          <MessageAction icon="copy" label="Copy" />
          {!from && <MessageAction icon="pencil-simple" label="Edit" />}
        </span>
      </div>
    </div>
  );
}

export function EndedMark({ status }: { status: 'completed' | 'failed' | 'stopped' }) {
  const name = status === 'failed' ? 'x' : status === 'stopped' ? 'prohibit' : 'check';
  return (
    <Icon name={name} className={`w-3.5 h-3.5 shrink-0 ${status === 'failed' ? 'text-error' : 'text-text-tertiary'}`} />
  );
}

export function EndedLine({
  status,
  text,
  ms,
}: {
  status: 'completed' | 'failed' | 'stopped';
  text: string;
  ms?: number;
}) {
  return (
    <div className="chat-said-in flex items-center gap-2 text-[13px] text-text-tertiary">
      <EndedMark status={status} />
      <FadeLine>{text}</FadeLine>
      <Span ms={ms} />
    </div>
  );
}

export function NoticeLine({ text, level = 'info' }: { text: string; level?: 'info' | 'warning' | 'error' }) {
  return (
    <div
      className={`text-[13px] break-words ${level === 'error' ? 'text-error' : level === 'warning' ? 'text-text-secondary' : 'text-text-tertiary'}`}
    >
      {text}
    </div>
  );
}
