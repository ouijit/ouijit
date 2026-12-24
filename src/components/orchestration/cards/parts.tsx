import type { ReactNode } from 'react';
import { FadeLine } from '../../ui/FadeLine';
import { Icon } from '../../terminal/Icon';
import { StatusGlyph } from '../../terminal/StatusDot';
import { ContextRing } from '../../chat/ContextUsage';
import { CHAT_AGENT_LABELS } from '../../../chat/preferences';
import type { OrchChat, OrchPr } from '../../../orchestration/types';
import type { GNode, Tree } from '../graph';
import { NodeMark } from '../NodeMark';

export interface CardContext {
  tree: Tree;
  now: number;
  projectName: (path: string | null) => string | null;
  where: (host: string) => string;
  onOpen: () => void;
}

export const cap = (w: string) => (w ? w[0].toUpperCase() + w.slice(1) : w);
export const num = (v: number) => v.toLocaleString();

export function Head({ node, sub, pill }: { node: GNode; sub: string; pill?: string }) {
  return (
    <div className="top flex gap-2.5 items-center px-3.5 py-3">
      {node.kind !== 'sub' && (
        <span className="w-4 h-4 shrink-0 flex items-center justify-center mr-1 scale-125 origin-left">
          <NodeMark node={node} />
        </span>
      )}
      <div className="min-w-0 flex-1">
        <FadeLine className="block text-[13px] font-semibold">{node.label}</FadeLine>
        <FadeLine className="block text-text-secondary">{sub}</FadeLine>
      </div>
      {pill && (
        <span className="shrink-0 font-mono text-[11px] leading-none px-2 py-1 rounded-full text-text-secondary bg-ink/[0.06]">
          {pill}
        </span>
      )}
    </div>
  );
}

export function NowLine({ node, text }: { node: GNode; text: string | null }) {
  if (!text || !(node.working || node.needs)) return null;
  return (
    <div className="sec flex items-center gap-2 min-w-0" data-testid="overview-card-now">
      <StatusGlyph status="thinking" unread={node.needs} />
      <FadeLine className="block min-w-0 text-text-secondary">{text}</FadeLine>
    </div>
  );
}

export function nowOf(node: GNode, step: string | null): string | null {
  if (node.needs) return 'Waiting on you';
  if (node.working) return step || 'Working';
  return null;
}

export function Line({ icon, tone, children }: { icon?: string; tone?: string; children: ReactNode }) {
  return (
    <div className="ln">
      {icon && <Icon name={icon} className={`w-3.5 h-3.5 ${tone || 'text-text-tertiary'}`} />}
      {children}
    </div>
  );
}

export function Nums({ items }: { items: { value: ReactNode; label: string; tone?: string }[] }) {
  return (
    <div className="flex gap-[22px]">
      {items.map((item) => (
        <div key={item.label} className="min-w-0">
          <b
            className={`block text-[17px] font-semibold tracking-[-0.01em] leading-[1.2] whitespace-nowrap tabular-nums ${item.tone ?? ''}`}
          >
            {item.value}
          </b>
          <span className="text-[11px] text-text-tertiary whitespace-nowrap">{item.label}</span>
        </div>
      ))}
    </div>
  );
}

export function Heading({ children }: { children: ReactNode }) {
  return <div className="text-[11px] text-text-tertiary mb-1.5">{children}</div>;
}

export function Foot({ ctx, words, context }: { ctx: CardContext; words: string; context?: number | null }) {
  return (
    <div className="foot">
      <FadeLine className="flex-1">{words}</FadeLine>
      {context != null && (
        <>
          <span className={context >= 90 ? 'text-vcs-modified' : 'text-text-secondary'}>
            <ContextRing share={Math.min(1, context / 100)} size={14} />
          </span>
          <span>{context}%</span>
        </>
      )}
      <button
        type="button"
        onClick={ctx.onOpen}
        className="shrink-0 rounded-full px-2.5 py-0.5 text-[11.5px] text-text-primary bg-ink/[0.08] hover:bg-ink/[0.14] transition-colors"
      >
        Open
      </button>
    </div>
  );
}

export function agentWords(chat: OrchChat | undefined, where: string): string {
  if (!chat) return 'No agent open';
  return [
    chat.agent && CHAT_AGENT_LABELS[chat.agent],
    chat.mode && `${chat.mode} mode`,
    chat.sandboxed ? 'sandboxed' : 'on the host',
    where,
  ]
    .filter(Boolean)
    .join(' · ');
}

export function ChecksLine({ pr }: { pr: OrchPr }) {
  if (pr.checks === 'success')
    return (
      <Line icon="check-circle" tone="text-vcs-added">
        <span>Checks passing</span>
      </Line>
    );
  if (pr.checks === 'failure')
    return (
      <Line icon="x-circle" tone="text-vcs-deleted">
        <span className="text-vcs-deleted">Checks failing</span>
      </Line>
    );
  if (pr.checks === 'pending')
    return (
      <Line icon="clock" tone="text-vcs-modified">
        <span>Checks running</span>
      </Line>
    );
  return (
    <Line icon="clock">
      <span className="text-text-secondary">No checks yet</span>
    </Line>
  );
}

export const PR_TONE: Record<OrchPr['state'], string> = {
  open: 'text-vcs-added',
  merged: 'text-ansi-magenta',
  closed: 'text-vcs-deleted',
};
