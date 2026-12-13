import { useState, type HTMLAttributes, type ReactNode } from 'react';
import { FadeLine } from '../ui/FadeLine';
import { Icon } from '../terminal/Icon';
import { ChatMarkdown } from './ChatMarkdown';

export function DecisionCard({
  title,
  mark,
  actions,
  children,
  ...rest
}: { title: ReactNode; mark?: ReactNode; actions?: ReactNode; children?: ReactNode } & Omit<
  HTMLAttributes<HTMLDivElement>,
  'title'
>) {
  return (
    <div
      className="min-w-0 glass-bevel relative border border-bezel-panel rounded-[14px] overflow-hidden bg-terminal-bg"
      {...rest}
    >
      <div className="flex items-center justify-between gap-3 min-h-9 px-3 py-1.5">
        <div className="flex items-center gap-2 min-w-0">
          {mark ?? (
            <span
              className="w-1.5 h-1.5 rounded-full shrink-0 self-start mt-1.5"
              style={{ background: 'var(--color-status-unread)' }}
              aria-hidden="true"
            />
          )}
          <span className="min-w-0 font-mono text-[12px] leading-[18px] font-medium text-text-primary break-words">
            {title}
          </span>
        </div>
        {actions && <div className="flex items-center gap-2 shrink-0">{actions}</div>}
      </div>
      {children && <div className="px-3.5 pb-3 flex flex-col gap-2.5 text-[13px] leading-snug">{children}</div>}
    </div>
  );
}

export function CommandBlock({ command }: { command: string }) {
  const fence = command.includes('```') ? '~~~~' : '```';
  return <ChatMarkdown text={`${fence}sh\n${command}\n${fence}`} />;
}

export function OutputBlock({ text, className = '' }: { text: string; className?: string }) {
  return (
    <pre
      className={`font-mono text-[12px] leading-[1.45] text-text-secondary whitespace-pre-wrap break-words max-h-72 overflow-y-auto rounded-[8px] bg-ink/[0.04] px-3 py-2 ${className}`}
    >
      {text}
    </pre>
  );
}

export function firstLine(text: string): string {
  return text.trim().split('\n')[0];
}

const LABEL_TONE = { ok: 'text-success', error: 'text-error' } as const;

/** A request as one quiet line; what it asked for in full behind the disclosure. */
export function SettledLine({
  summary,
  label,
  tone,
  command,
  detail,
  output,
  aside,
  children,
  open: openProp,
}: {
  summary: string;
  label: string | null;
  tone?: keyof typeof LABEL_TONE;
  command?: string;
  detail?: string;
  output?: string;
  aside?: ReactNode;
  children?: ReactNode;
  open?: boolean;
}) {
  const [ownOpen, setOwnOpen] = useState(openProp ?? false);
  const open = ownOpen;
  const opens = children !== undefined || output !== undefined || !!command || !!detail;
  return (
    <div className="min-w-0 flex flex-col">
      <div className="min-w-0 flex items-center gap-1.5">
        <button
          type="button"
          className="flex-1 min-w-0 min-h-[22px] flex items-center gap-2 text-left text-[13px] text-text-tertiary hover:text-text-primary transition-colors duration-100 disabled:hover:text-text-tertiary"
          onClick={() => setOwnOpen(!open)}
          disabled={!opens}
          aria-expanded={opens ? open : undefined}
        >
          <Icon name={open && opens ? 'caret-down' : 'caret-right'} className="w-3 h-3 shrink-0" />
          <FadeLine className={`flex-1 ${tone === 'error' ? 'text-error' : ''}`}>{summary}</FadeLine>
          {label && (
            <span className={`shrink-0 text-[12px] tabular-nums ${tone ? LABEL_TONE[tone] : ''}`}>{label}</span>
          )}
        </button>
        {aside}
      </div>
      {open && opens && (
        <div className="pl-5 min-w-0">
          {children !== undefined ? (
            children
          ) : output !== undefined ? (
            <OutputBlock text={output} />
          ) : command ? (
            <CommandBlock command={command} />
          ) : (
            <div className="text-[13px] text-text-secondary whitespace-pre-wrap break-words py-1">{detail}</div>
          )}
        </div>
      )}
    </div>
  );
}

/** A pending request's answers, the first (or allow) one primary. */
export function RequestCard({
  title,
  command,
  detail,
  options,
}: {
  title: string;
  command?: string;
  detail?: string;
  options: string[];
}) {
  return (
    <DecisionCard title={title}>
      {command && <CommandBlock command={command} />}
      {detail && (
        <pre className="font-mono text-[12px] text-text-secondary whitespace-pre-wrap break-words max-h-48 overflow-y-auto">
          {detail}
        </pre>
      )}
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {options.map((option, index) => (
            <button
              key={option}
              type="button"
              className={index === 0 ? 'btn-primary btn-compact' : 'btn-secondary btn-compact'}
            >
              {option}
            </button>
          ))}
          <button
            type="button"
            className="ml-auto text-[12px] text-text-tertiary hover:text-text-primary transition-colors duration-100"
          >
            Decline with a note
          </button>
        </div>
      </div>
    </DecisionCard>
  );
}
