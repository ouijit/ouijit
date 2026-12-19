import type { CSSProperties, ReactNode } from 'react';
import { StageGlyph, TodoStackGlyph } from '../../../src/components/sidebar/StageIcon';
import { StatusGlyph } from '../../../src/components/terminal/StatusDot';
import { SegmentedGroup, segmentAccent, segmentBase, segmentQuiet } from '../../../src/components/ui/SegmentedGroup';
import { FadeLine } from '../../../src/components/ui/FadeLine';
import { ago, attentionOf, detailOf, isWorking, projectOf, type Attention, type Item, type Project } from './data';

import caretLeft from '@phosphor-icons/core/assets/regular/caret-left.svg?raw';
import caretRight from '@phosphor-icons/core/assets/regular/caret-right.svg?raw';
import caretDown from '@phosphor-icons/core/assets/regular/caret-down.svg?raw';
import magnifyingGlass from '@phosphor-icons/core/assets/regular/magnifying-glass.svg?raw';
import sidebarSimple from '@phosphor-icons/core/assets/regular/sidebar-simple.svg?raw';
import chatCircle from '@phosphor-icons/core/assets/regular/chat-circle.svg?raw';
import terminalWindow from '@phosphor-icons/core/assets/regular/terminal-window.svg?raw';
import tray from '@phosphor-icons/core/assets/regular/tray.svg?raw';
import folders from '@phosphor-icons/core/assets/regular/folders.svg?raw';
import hardDrives from '@phosphor-icons/core/assets/regular/hard-drives.svg?raw';
import listChecks from '@phosphor-icons/core/assets/regular/list-checks.svg?raw';
import kanban from '@phosphor-icons/core/assets/regular/kanban.svg?raw';
import plus from '@phosphor-icons/core/assets/regular/plus.svg?raw';
import dotsThree from '@phosphor-icons/core/assets/regular/dots-three.svg?raw';
import pushPin from '@phosphor-icons/core/assets/regular/push-pin.svg?raw';
import warningCircle from '@phosphor-icons/core/assets/regular/warning-circle.svg?raw';
import gear from '@phosphor-icons/core/assets/regular/gear.svg?raw';
import gitPullRequest from '@phosphor-icons/core/assets/regular/git-pull-request.svg?raw';
import desktop from '@phosphor-icons/core/assets/regular/desktop.svg?raw';
import squaresFour from '@phosphor-icons/core/assets/regular/squares-four.svg?raw';
import check from '@phosphor-icons/core/assets/regular/check.svg?raw';

const ICONS: Record<string, string> = {
  'caret-left': caretLeft,
  'caret-right': caretRight,
  'caret-down': caretDown,
  'magnifying-glass': magnifyingGlass,
  'sidebar-simple': sidebarSimple,
  'chat-circle': chatCircle,
  'terminal-window': terminalWindow,
  tray,
  folders,
  'hard-drives': hardDrives,
  'list-checks': listChecks,
  kanban,
  plus,
  'dots-three': dotsThree,
  'push-pin': pushPin,
  'warning-circle': warningCircle,
  gear,
  'git-pull-request': gitPullRequest,
  desktop,
  'squares-four': squaresFour,
  check,
};

export function Icon({ name, className = 'w-4 h-4', style }: { name: string; className?: string; style?: CSSProperties }) {
  const raw = ICONS[name] ?? '';
  const inner = /<svg[^>]*>([\s\S]*)<\/svg>/.exec(raw)?.[1] ?? '';
  return (
    <svg
      viewBox="0 0 256 256"
      fill="currentColor"
      className={`shrink-0 ${className}`}
      style={style}
      dangerouslySetInnerHTML={{ __html: inner }}
    />
  );
}

export { FadeLine, StageGlyph, TodoStackGlyph, StatusGlyph };

export const ROW =
  'w-full h-7 flex items-center gap-2 pl-2 pr-2 rounded-[7px] text-[13px] text-left whitespace-nowrap transition-colors duration-100';
export const ROW_IDLE = 'hover:bg-ink/5';
export const ROW_SELECTED = 'bg-accent/15';
export const DIM = 'color-mix(in srgb, var(--color-text-primary) 62%, transparent)';
export const SELECTED_ID = 't660';

export function ProjectTile({ project, size = 16, className = '' }: { project: Project; size?: number; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={`shrink-0 flex items-center justify-center font-bold text-white project-tile ${className}`}
      style={{
        width: size,
        height: size,
        borderRadius: size >= 28 ? 9 : size >= 20 ? 6 : 4,
        fontSize: size >= 28 ? 12 : size >= 20 ? 9 : 7,
        background: project.unknown ? 'transparent' : project.color,
        border: project.unknown ? '1px dashed color-mix(in srgb, var(--color-ink) 35%, transparent)' : undefined,
        color: project.unknown ? 'var(--color-text-secondary)' : undefined,
        textShadow: project.unknown ? undefined : '0 1px 1px rgba(0, 0, 0, 0.2)',
      }}
    >
      {project.initials}
    </span>
  );
}

/** What the row is: a task's column, or a chat or terminal. Always quiet; state lives on the right. */
export function KindGlyph({ item }: { item: Item }) {
  if (item.kind === 'task') return <StageGlyph status={item.stage ?? 'todo'} />;
  return (
    <Icon
      name={item.kind === 'chat' ? 'chat-circle' : 'terminal-window'}
      className="w-3.5 h-3.5"
      style={{ color: 'color-mix(in srgb, var(--color-ink) 40%, transparent)' }}
    />
  );
}

const MARK_COLOR: Record<Attention, string> = {
  approval: 'var(--color-claude)',
  failed: 'var(--color-error)',
  finished: 'var(--color-status-unread)',
  review: 'var(--color-text-secondary)',
};

export const ATTENTION_WORD: Record<Attention, string> = {
  approval: 'Approve',
  failed: 'Failed',
  finished: 'Done',
  review: 'Review',
};

/**
 * The right edge of a row: one mark that says what it wants. Approve and Failed
 * get a word because they block; Done is the unread dot; working is the grid.
 */
export function StateMark({ item, words = true }: { item: Item; words?: boolean }) {
  const attention = attentionOf(item);
  if (attention === 'approval' || attention === 'failed') {
    return words ? (
      <span
        className="shrink-0 h-[18px] px-1.5 rounded-full flex items-center text-[11px] font-semibold"
        style={{
          color: MARK_COLOR[attention],
          background: `color-mix(in srgb, ${MARK_COLOR[attention]} 16%, transparent)`,
        }}
      >
        {ATTENTION_WORD[attention]}
      </span>
    ) : (
      <span className="w-2 h-2 rounded-full shrink-0" style={{ background: MARK_COLOR[attention] }} />
    );
  }
  if (attention === 'finished') return <StatusGlyph status="ready" unread />;
  if (isWorking(item)) return <StatusGlyph status="thinking" />;
  if (item.diff) return <span className="shrink-0 font-mono text-[10.5px] text-text-tertiary">{item.diff}</span>;
  return null;
}

export function Ago({ item, className = '' }: { item: Item; className?: string }) {
  return (
    <span className={`shrink-0 w-6 text-right font-mono text-[10.5px] text-text-tertiary tabular-nums ${className}`}>
      {ago(item.ago)}
    </span>
  );
}

export function titleStyle(item: Item): CSSProperties {
  const attention = attentionOf(item);
  const live = attention || isWorking(item);
  return {
    color: live ? 'var(--color-text-primary)' : item.sessions.length ? DIM : 'var(--color-text-tertiary)',
    fontWeight: attention && attention !== 'review' ? 600 : 400,
  };
}

/** The one-line row every direction shares: what it is, its title, what it wants, how long ago. */
export function Row({
  item,
  showProject = false,
  indent = 0,
  hideAgo = false,
  words = true,
  detail = false,
}: {
  item: Item;
  showProject?: boolean;
  indent?: number;
  hideAgo?: boolean;
  words?: boolean;
  /** Blocking or finished rows grow a second line saying what happened, so the title keeps its width. */
  detail?: boolean;
}) {
  const project = projectOf(item);
  const attention = attentionOf(item);
  const said = detailOf(item);
  if (detail && attention && attention !== 'review' && said) {
    return (
      <div
        className={`w-full flex flex-col gap-px pl-2 pr-2 py-[5px] rounded-[7px] text-[13px] ${item.id === SELECTED_ID ? ROW_SELECTED : ROW_IDLE}`}
        style={indent ? { paddingLeft: 8 + indent } : undefined}
      >
        <div className="flex items-start gap-2">
          <span className="w-3.5 h-[18px] flex items-center justify-center shrink-0">
            {showProject && project ? <ProjectTile project={project} size={14} /> : <KindGlyph item={item} />}
          </span>
          <span className="flex-1 min-w-0 leading-[18px] line-clamp-2" style={titleStyle(item)}>
            {item.title}
          </span>
          {!hideAgo && <Ago item={item} className="leading-[18px]" />}
        </div>
        <div className="flex items-center gap-1.5 h-4 pl-[22px] text-[11.5px] min-w-0">
          <span className="shrink-0 font-semibold" style={{ color: MARK_COLOR[attention] }}>
            {attention === 'finished' ? 'Finished' : ATTENTION_WORD[attention]}
          </span>
          <FadeLine
            className={`flex-1 text-text-secondary ${attention === 'approval' ? 'font-mono text-[11px]' : ''}`}
          >
            {said}
          </FadeLine>
        </div>
      </div>
    );
  }
  return (
    <div
      className={`${ROW} ${item.id === SELECTED_ID ? ROW_SELECTED : ROW_IDLE}`}
      style={indent ? { paddingLeft: 8 + indent } : undefined}
    >
      <span className="w-3.5 h-3.5 flex items-center justify-center shrink-0">
        {showProject && project ? <ProjectTile project={project} size={14} /> : <KindGlyph item={item} />}
      </span>
      <FadeLine className="flex-1" style={titleStyle(item)}>
        {item.title}
      </FadeLine>
      {showProject && project && item.kind !== 'task' && <KindGlyph item={item} />}
      <StateMark item={item} words={words} />
      {!hideAgo && <Ago item={item} />}
    </div>
  );
}

/** Two lines: the title wraps instead of truncating, and the second line says why it is here. */
export function InboxRow({
  item,
  actions = false,
  showProject = true,
}: {
  item: Item;
  actions?: boolean;
  showProject?: boolean;
}) {
  const project = projectOf(item);
  const attention = attentionOf(item);
  const detail = detailOf(item);
  const selected = item.id === SELECTED_ID;
  return (
    <div className={`w-full flex gap-2 pl-2 pr-2 py-[7px] rounded-[9px] ${selected ? ROW_SELECTED : ROW_IDLE}`}>
      <span className="w-3.5 h-[18px] flex items-center justify-center shrink-0">
        {attention === 'review' ? <StageGlyph status="in_review" /> : <StateMark item={item} words={false} />}
      </span>
      <div className="flex-1 min-w-0 flex flex-col gap-0.5">
        <div className="flex items-start gap-2">
          <span
            className="flex-1 min-w-0 text-[13px] leading-[18px] line-clamp-2"
            style={{ color: 'var(--color-text-primary)', fontWeight: attention === 'review' ? 400 : 600 }}
          >
            {item.title}
          </span>
          <Ago item={item} className="leading-[18px]" />
        </div>
        <div className="flex items-center gap-1.5 text-[12px] leading-4 text-text-secondary min-w-0">
          {showProject && project && (
            <>
              <ProjectTile project={project} size={12} />
              <span className="shrink-0">{project.name}</span>
              <span className="text-text-tertiary">·</span>
            </>
          )}
          {!project && showProject && (
            <>
              <Icon name="chat-circle" className="w-3 h-3 text-text-tertiary" />
              <span className="shrink-0">Chat</span>
              <span className="text-text-tertiary">·</span>
            </>
          )}
          <FadeLine className="flex-1">
            {attention === 'approval' && (
<span className="font-mono text-[11px] text-text-primary">{detail}</span>
            )}
            {attention === 'failed' && <span style={{ color: 'var(--color-error)' }}>{detail}</span>}
            {attention === 'finished' && <span>{detail}</span>}
            {attention === 'review' && <span className="font-mono text-[11px]">{item.diff ?? 'Ready for review'}</span>}
          </FadeLine>
        </div>
        {actions && attention === 'approval' && (
          <div className="flex gap-1.5 pt-1.5">
            <Pill accent>Approve</Pill>
            <Pill>Deny</Pill>
            <Pill>Open</Pill>
          </div>
        )}
      </div>
    </div>
  );
}

export function Pill({ children, accent = false }: { children: ReactNode; accent?: boolean }) {
  return (
    <button
      type="button"
      className={`h-6 px-2.5 rounded-full text-[12px] font-medium transition-colors duration-150 ${
        accent ? 'bg-accent text-accent-ink hover:bg-accent-hover' : 'bg-ink/[0.07] text-text-primary hover:bg-ink/[0.12]'
      }`}
    >
      {children}
    </button>
  );
}

export function Count({ n, tone = 'quiet' }: { n: number; tone?: 'quiet' | 'accent' }) {
  return (
    <span
      className={`shrink-0 min-w-[18px] h-[17px] px-1.5 rounded-full flex items-center justify-center text-[11px] font-semibold tabular-nums ${
        tone === 'accent' ? 'bg-accent text-accent-ink' : 'bg-ink/[0.07] text-text-secondary'
      }`}
    >
      {n}
    </span>
  );
}

export function SectionLabel({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return (
    <div className="h-[26px] shrink-0 flex items-center gap-2 pl-2 pr-1 text-[11.5px] font-semibold text-text-secondary">
      <span className="flex-1 min-w-0 truncate">{children}</span>
      {right}
    </div>
  );
}

export function TodoRow({ n, indent = 0 }: { n: number; indent?: number }) {
  return (
    <div className={`${ROW} ${ROW_IDLE}`} style={indent ? { paddingLeft: 8 + indent } : undefined}>
      <span className="w-3.5 h-3.5 flex items-center justify-center shrink-0">
        <TodoStackGlyph />
      </span>
      <span className="flex-1 min-w-0 truncate" style={{ color: DIM }}>
        To do
      </span>
      <Count n={n} />
    </div>
  );
}

export function MachineChip({ name }: { name: string }) {
  return (
    <span className="shrink-0 flex items-center gap-1 text-[11px] font-medium text-text-tertiary">
      <Icon name="hard-drives" className="w-3 h-3" />
      {name}
    </span>
  );
}

const HEADER_BTN =
  'w-9 h-9 flex items-center justify-center rounded-[10px] text-text-secondary transition-colors duration-150 hover:bg-background-secondary hover:text-text-primary [&>svg]:w-5 [&>svg]:h-5';

export function SidebarHeader({ leftPad = 0 }: { leftPad?: number }) {
  return (
    <div className="h-[72px] shrink-0 flex items-center justify-end gap-0.5 px-2.5" style={{ paddingLeft: leftPad }}>
      <span className="w-8 h-9 flex items-center justify-center text-text-tertiary opacity-50">
        <Icon name="caret-left" className="w-[18px] h-[18px]" />
      </span>
      <span className="w-8 h-9 flex items-center justify-center text-text-tertiary opacity-50">
        <Icon name="caret-right" className="w-[18px] h-[18px]" />
      </span>
      <button type="button" className={HEADER_BTN} aria-label="Search">
        <Icon name="magnifying-glass" />
      </button>
      <button type="button" className={HEADER_BTN} aria-label="Hide sidebar">
        <Icon name="sidebar-simple" />
      </button>
    </div>
  );
}

export interface ViewOption {
  id: string;
  icon: string;
  label: string;
  badge?: number;
}

/** The app's segmented group. Icon-only segments, with the chosen one also naming itself. */
export function ViewSwitch({
  options,
  value,
  onChange,
  labels = 'active',
}: {
  options: ViewOption[];
  value: string;
  onChange: (id: string) => void;
  labels?: 'active' | 'all';
}) {
  return (
    <SegmentedGroup>
      {options.map((o) => {
        const active = o.id === value;
        return (
          <button
            key={o.id}
            type="button"
            aria-label={o.label}
            title={o.label}
            onClick={() => onChange(o.id)}
            className={`${segmentBase} ${active ? segmentAccent : segmentQuiet} ${active || labels === 'all' ? '' : 'px-2'}`}
          >
            <Icon name={o.icon} className="w-3.5 h-3.5" />
            {(active || labels === 'all') && <span>{o.label}</span>}
            {!active && o.badge ? (
              <span className="text-[11px] font-semibold tabular-nums text-accent">{o.badge}</span>
            ) : null}
          </button>
        );
      })}
    </SegmentedGroup>
  );
}

export function Caret({ open }: { open: boolean }) {
  return (
    <span className="w-4 h-5 flex items-center justify-center shrink-0 text-text-tertiary">
      <Icon name="caret-right" className="w-3 h-3" style={{ transform: open ? 'rotate(90deg)' : undefined }} />
    </span>
  );
}
