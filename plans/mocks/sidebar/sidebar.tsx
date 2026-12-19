import { useState, type CSSProperties, type ReactNode } from 'react';
import { Icon } from '../../../src/components/terminal/Icon';
import { StatusGlyph } from '../../../src/components/terminal/StatusDot';
import { StageGlyph, TodoStackGlyph } from '../../../src/components/sidebar/StageIcon';
import { ProjectTile } from '../../../src/components/ProjectTile';
import { ProjectAvatar } from '../../../src/components/ProjectAvatar';
import { FadeLine } from '../../../src/components/ui/FadeLine';
import { MenuDivider, MenuItem, MenuPopover } from '../../../src/components/ui/Menu';
import { SettingsTrigger } from '../../../src/components/ui/SettingsTrigger';
import {
  HOME_CHATS,
  MACHINES,
  PROJECTS,
  SHOWN,
  isRemote,
  needsYou,
  termsOf,
  type HomeChat,
  type Item,
  type Project,
  type Term,
} from './data';

export type Variant = 'today' | 'A' | 'B' | 'C';
export type View = 'project' | 'machine' | 'tag' | 'inbox' | 'tasks';

// Copied from src/components/sidebar/SidebarRows.tsx and SidebarReact.tsx.
const ROW =
  'w-full h-7 flex items-center gap-2 pl-2 pr-2.5 rounded-[7px] text-[13px] text-left whitespace-nowrap transition-colors duration-100';
const ROW_IDLE = 'hover:bg-ink/5';
const ROW_SELECTED = 'bg-accent/15';
const DIM = 'color-mix(in srgb, var(--color-text-primary) 62%, transparent)';
const FAINT = 'var(--color-text-tertiary)';
const ARROW =
  'w-8 h-9 flex items-center justify-center rounded-[10px] transition-colors duration-150 [&>svg]:w-[18px] [&>svg]:h-[18px] text-text-secondary hover:bg-background-secondary hover:text-text-primary';
const HEADER_BUTTON =
  'w-9 h-9 flex items-center justify-center rounded-[10px] text-text-secondary transition-colors duration-150 hover:bg-background-secondary hover:text-text-primary [&>svg]:w-5 [&>svg]:h-5';
const ROW_BUTTON =
  'w-6 h-6 flex items-center justify-center rounded-md transition-colors duration-100 text-text-secondary hover:text-text-primary hover:bg-ink/10';

const VIEW_LABELS: Record<View, string> = {
  project: 'Projects',
  machine: 'Machines',
  tag: 'Tags',
  inbox: 'Inbox',
  tasks: 'Tasks',
};

type Ctx = { variant: Variant; view: View };

function Row({
  icon,
  title,
  bright,
  faint,
  unread,
  selected,
  mono,
  detail,
  trailing,
}: {
  icon?: ReactNode;
  title: string;
  bright?: boolean;
  faint?: boolean;
  unread?: boolean;
  selected?: boolean;
  mono?: boolean;
  detail?: string;
  trailing?: ReactNode;
}) {
  return (
    <div
      className={`group/row relative ${ROW} ${selected ? ROW_SELECTED : ROW_IDLE} cursor-default select-none`}
      data-sidebar-row
      data-selected={selected || undefined}
    >
      {icon !== undefined && <span className="w-3.5 h-3.5 flex items-center justify-center shrink-0">{icon}</span>}
      <span className="flex-1 min-w-0 h-full flex items-center gap-2">
        <FadeLine
          className={`flex-1 ${mono ? 'font-mono text-[11.5px]' : ''}`}
          style={{
            color: bright ? 'var(--color-text-primary)' : faint ? FAINT : DIM,
            fontWeight: unread ? 600 : undefined,
          }}
        >
          {title}
        </FadeLine>
        {detail && <span className="shrink-0 font-mono text-[10.5px] text-text-tertiary">{detail}</span>}
        {trailing}
      </span>
    </div>
  );
}

function Slot({ children }: { children?: ReactNode }) {
  return <span className="w-3.5 flex items-center justify-center shrink-0">{children}</span>;
}

/** Today every open terminal shows its dot, idle ones included. Redesigned, only working, failed and wants-you do. */
function Status({ term, ctx }: { term: Term; ctx: Ctx }) {
  if (ctx.variant === 'today') {
    const quiet = term.chat && term.status !== 'thinking' && term.status !== 'error' && !term.unread;
    return <Slot>{!quiet && <StatusGlyph status={term.status} unread={term.unread} />}</Slot>;
  }
  const shows = term.unread || term.status === 'thinking' || term.status === 'error';
  return <Slot>{shows && <StatusGlyph status={term.status} unread={term.unread} />}</Slot>;
}

function urgent(terms: Term[]): Term | undefined {
  return (
    terms.find((t) => t.unread) ?? terms.find((t) => t.status === 'error') ?? terms.find((t) => t.status === 'thinking')
  );
}

function ItemRows({ item, ctx, detail }: { item: Item; ctx: Ctx; detail?: string }) {
  const tasksOnly = ctx.view === 'tasks' || ctx.view === 'inbox';
  if (item.kind === 'loose') {
    const t = item.term;
    return (
      <Row
        icon={<Icon name={t.chat ? 'chat-circle' : 'terminal-window'} className="w-3.5 h-3.5 text-text-tertiary" />}
        title={item.title}
        bright={t.unread || t.id === SHOWN}
        unread={t.unread}
        selected={t.id === SHOWN}
        detail={detail}
        trailing={<Status term={t} ctx={ctx} />}
      />
    );
  }
  const icon = <StageGlyph status={item.stage} />;
  if (item.terms.length === 0) return <Row icon={icon} title={item.title} faint detail={detail} />;
  if (item.terms.length === 1 || (tasksOnly && ctx.variant !== 'today')) {
    const t = item.terms.length === 1 ? item.terms[0] : (urgent(item.terms) ?? item.terms[0]);
    const anyUnread = item.terms.some((x) => x.unread);
    const shown = item.terms.some((x) => x.id === SHOWN);
    return (
      <Row
        icon={icon}
        title={item.title}
        bright={anyUnread || shown}
        unread={anyUnread}
        selected={shown}
        detail={detail}
        trailing={<Status term={t} ctx={ctx} />}
      />
    );
  }
  const anyUnread = item.terms.some((t) => t.unread);
  return (
    <>
      <Row icon={icon} title={item.title} bright={anyUnread} unread={anyUnread} detail={detail} />
      {item.terms.map((t) => (
        <Row
          key={t.id}
          icon={ctx.variant === 'today' ? <span className="font-mono text-xs opacity-45">└</span> : null}
          title={t.label}
          mono
          bright={t.unread || t.id === SHOWN}
          unread={t.unread}
          selected={t.id === SHOWN}
          trailing={<Status term={t} ctx={ctx} />}
        />
      ))}
    </>
  );
}

function TodoRow({ n, ctx }: { n: number; ctx: Ctx }) {
  if (ctx.variant === 'today') {
    return (
      <div className={`${ROW} ${ROW_IDLE} cursor-default select-none`}>
        <span className="w-3.5 h-3.5 flex items-center justify-center shrink-0">
          <TodoStackGlyph />
        </span>
        <span className="flex-1 min-w-0 truncate" style={{ color: DIM }}>
          To do
        </span>
        <span className="shrink-0 min-w-[18px] h-[17px] px-1.5 rounded-full bg-ink/[0.07] flex items-center justify-center text-[11px] font-medium text-text-secondary">
          {n}
        </span>
      </div>
    );
  }
  return (
    <div className={`${ROW} ${ROW_IDLE} cursor-default select-none`}>
      <span className="w-3.5 h-3.5 flex items-center justify-center shrink-0">
        <StageGlyph status="todo" />
      </span>
      <span className="flex-1 min-w-0 truncate" style={{ color: FAINT }}>
        To do
      </span>
      <span className="shrink-0 text-[11.5px] tabular-nums text-text-tertiary">{n}</span>
    </div>
  );
}

function Caret({ open, style }: { open: boolean; style?: CSSProperties }) {
  return (
    <Icon
      name="caret-right"
      className="w-3 h-3 transition-transform duration-150 ease-out"
      style={{ transform: open ? 'rotate(90deg)' : 'none', ...style }}
    />
  );
}

function urgentOf(items: Item[]): Term | undefined {
  return urgent(items.flatMap(termsOf));
}

/** Today's group header: caret first, then the tile, so a group's name sits right of its rows' glyphs. */
function TodayHeader({
  name,
  icon,
  right,
  open,
  onToggle,
  dots,
}: {
  name: string;
  icon?: ReactNode;
  right?: ReactNode;
  open: boolean;
  onToggle: () => void;
  dots?: Term;
}) {
  return (
    <div className={`group/header h-7 flex items-center gap-0.5 px-1 rounded-[7px] ${ROW_IDLE}`}>
      <button
        type="button"
        className="w-5 h-5 flex items-center justify-center shrink-0 rounded-md text-text-secondary hover:text-text-primary hover:bg-ink/10"
        onClick={onToggle}
      >
        <Caret open={open} />
      </button>
      <span className="flex-1 min-w-0 h-7 flex items-center gap-2 pl-0.5 pr-1 text-left text-[13px] font-medium text-text-primary">
        {icon}
        <FadeLine className="flex-1">{name}</FadeLine>
        {right}
        {!open && dots && <StatusGlyph status={dots.status} unread={dots.unread} />}
      </span>
    </div>
  );
}

/**
 * Redesigned header: the tile sits in the rows' glyph column and the caret
 * shows on hover at the far end. A is a row like its children; B is a label.
 */
function Header({
  name,
  icon,
  right,
  open,
  onToggle,
  dots,
  ctx,
}: {
  name: string;
  icon?: ReactNode;
  right?: string;
  open: boolean;
  onToggle: () => void;
  dots?: Term;
  ctx: Ctx;
}) {
  const label = ctx.variant === 'B';
  return (
    <div
      className={`group/header h-7 flex items-center gap-2 pl-2 pr-1 rounded-[7px] cursor-default select-none ${label ? '' : ROW_IDLE}`}
      onClick={onToggle}
    >
      {icon && <span className="w-3.5 h-3.5 flex items-center justify-center shrink-0">{icon}</span>}
      <FadeLine
        className={`flex-1 ${label ? 'text-[12px] font-semibold text-text-secondary' : 'text-[13px] font-medium text-text-primary'}`}
      >
        {name}
      </FadeLine>
      {right && <span className="shrink-0 text-[11.5px] text-text-tertiary group-hover/header:hidden">{right}</span>}
      {!open && dots && (
        <span className="group-hover/header:hidden flex">
          <Slot>
            <StatusGlyph status={dots.status} unread={dots.unread} />
          </Slot>
        </span>
      )}
      <span className="w-5 h-5 hidden group-hover/header:flex items-center justify-center shrink-0 rounded-md text-text-tertiary">
        <Caret open={open} />
      </span>
    </div>
  );
}

function tileOf(project: Project, ctx: Ctx) {
  if (ctx.variant === 'B') {
    return (
      <ProjectAvatar
        project={project}
        className="w-3.5 h-3.5 rounded-[3px] text-[6.5px]"
        shadow="0 1px 1px rgba(0, 0, 0, 0.2)"
      />
    );
  }
  return <ProjectTile project={project} />;
}

function ProjectGroup({ project, ctx, showMachine = true }: { project: Project; ctx: Ctx; showMachine?: boolean }) {
  const today = ctx.variant === 'today';
  const items = ctx.view === 'tasks' ? project.items.filter((i) => i.kind === 'task') : project.items;
  const [open, setOpen] = useState(today || items.length > 0);
  if (ctx.view === 'tasks' && items.length === 0 && project.todo === 0) return null;
  const toggle = () => setOpen(!open);
  const dots = urgentOf(items);

  if (today) {
    const name = project.path ?? project.name;
    return (
      <div className="flex flex-col">
        <TodayHeader
          name={name}
          icon={project.path ? undefined : <ProjectTile project={project} />}
          right={
            isRemote(project) && !project.path ? (
              <span className="shrink-0 text-[11.5px] font-normal text-text-tertiary">{project.machine}</span>
            ) : undefined
          }
          open={open}
          onToggle={toggle}
          dots={dots}
        />
        {open && (
          <>
            {project.todo > 0 && <TodoRow n={project.todo} ctx={ctx} />}
            {items.map((item) => (
              <ItemRows key={item.id} item={item} ctx={ctx} />
            ))}
          </>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col">
      <Header
        name={project.name}
        icon={tileOf(project, ctx)}
        right={showMachine && isRemote(project) ? project.machine : undefined}
        open={open}
        onToggle={toggle}
        dots={dots}
        ctx={ctx}
      />
      {open && (
        <>
          {items.map((item) => (
            <ItemRows key={item.id} item={item} ctx={ctx} />
          ))}
          {project.todo > 0 && <TodoRow n={project.todo} ctx={ctx} />}
        </>
      )}
    </div>
  );
}

function ChatRows({ chat, ctx, detail }: { chat: HomeChat; ctx: Ctx; detail?: string }) {
  const term: Term | null = chat.unread
    ? { id: chat.id, label: chat.title, status: 'ready', unread: true }
    : chat.working
      ? { id: chat.id, label: chat.title, status: 'thinking' }
      : null;
  return (
    <Row
      icon={ctx.view === 'inbox' ? <Icon name="chat-circle" className="w-3.5 h-3.5 text-text-tertiary" /> : undefined}
      title={chat.title}
      unread={chat.unread}
      detail={detail}
      trailing={<Slot>{term && <StatusGlyph status={term.status} unread={term.unread} />}</Slot>}
    />
  );
}

function ChatGroup({ ctx }: { ctx: Ctx }) {
  const [open, setOpen] = useState(true);
  const rows = open && HOME_CHATS.map((chat) => <ChatRows key={chat.id} chat={chat} ctx={ctx} />);
  if (ctx.variant === 'today') {
    return (
      <div className="flex flex-col mb-2">
        <TodayHeader name="Chats" open={open} onToggle={() => setOpen(!open)} />
        {rows}
      </div>
    );
  }
  return (
    <div className="flex flex-col">
      <Header name="Chats" open={open} onToggle={() => setOpen(!open)} ctx={ctx} />
      {rows}
    </div>
  );
}

function SectionHeading({ children }: { children: ReactNode }) {
  return (
    <div className="h-[26px] shrink-0 flex items-center pl-2.5 pr-0.5 text-[11.5px] font-semibold text-text-secondary">
      {children}
    </div>
  );
}

function TodayTabs({ view, setView }: { view: View; setView: (v: View) => void }) {
  const tab = (value: View, label: string) => (
    <button
      type="button"
      className={`h-full transition-colors duration-100 ${
        view === value ? 'text-text-secondary' : 'text-text-tertiary hover:text-text-secondary'
      }`}
      onClick={() => setView(value)}
    >
      {label}
    </button>
  );
  return (
    <SectionHeading>
      <div className="h-full flex gap-3">
        {tab('project', 'Projects')}
        {tab('tag', 'Tags')}
      </div>
    </SectionHeading>
  );
}

/** The project settings dropdown: SettingsTrigger opening MenuPopover's MenuItems. */
function ViewPicker({
  view,
  setView,
  placement,
}: {
  view: View;
  setView: (v: View) => void;
  placement: 'bottom-start' | 'top-start';
}) {
  const [open, setOpen] = useState(false);
  const item = (v: View) => (
    <MenuItem
      key={v}
      label={VIEW_LABELS[v]}
      selected={v === view}
      onClick={() => {
        setOpen(false);
        setView(v);
      }}
    />
  );
  return (
    <MenuPopover
      open={open}
      onOpenChange={setOpen}
      placement={placement}
      className="w-48 max-h-[22rem]"
      trigger={(ref) => (
        <SettingsTrigger
          triggerRef={ref}
          label="View"
          value={VIEW_LABELS[view]}
          open={open}
          onToggle={() => setOpen(!open)}
        />
      )}
    >
      {(['project', 'machine', 'tag'] as const).map(item)}
      <MenuDivider />
      {(['inbox', 'tasks'] as const).map(item)}
    </MenuPopover>
  );
}

function Inbox({ ctx }: { ctx: Ctx }) {
  const rows = [
    ...HOME_CHATS.filter((c) => c.unread).map((chat) => ({
      ago: chat.ago,
      node: <ChatRows key={chat.id} chat={chat} ctx={ctx} />,
    })),
    ...PROJECTS.flatMap((p) =>
      p.items.filter(needsYou).map((item) => ({
        ago: item.ago,
        node: <ItemRows key={item.id} item={item} ctx={ctx} detail={p.name} />,
      })),
    ),
  ].sort((a, b) => a.ago - b.ago);
  if (rows.length === 0) {
    return <p className="px-2.5 py-1 text-[12.5px] leading-snug text-text-tertiary">Nothing needs you.</p>;
  }
  return <div className="flex flex-col">{rows.map((r) => r.node)}</div>;
}

function Tags({ ctx }: { ctx: Ctx }) {
  const all = PROJECTS.flatMap((p) => p.items.map((item) => ({ p, item })));
  const tagged = all.filter(({ item }) => termsOf(item).some((t) => t.tags?.includes('release')));
  const rest = all.filter((x) => !tagged.includes(x) && termsOf(x.item).length > 0);
  const group = (name: string, rows: typeof all, tag: boolean) => (
    <TagGroup key={name} name={name} tag={tag} ctx={ctx}>
      {rows.map(({ p, item }) => (
        <ItemRows key={item.id} item={item} ctx={ctx} detail={p.name} />
      ))}
    </TagGroup>
  );
  return (
    <div className={`flex flex-col ${ctx.variant === 'today' ? 'gap-1.5' : 'gap-3'}`}>
      {group('release', tagged, true)}
      {group('No tag', rest, false)}
    </div>
  );
}

function TagGroup({ name, tag, ctx, children }: { name: string; tag: boolean; ctx: Ctx; children: ReactNode }) {
  const [open, setOpen] = useState(true);
  const icon = tag ? <Icon name="tag" className="w-3.5 h-3.5 text-text-secondary" /> : undefined;
  return (
    <div className="flex flex-col">
      {ctx.variant === 'today' ? (
        <TodayHeader name={name} icon={icon} open={open} onToggle={() => setOpen(!open)} />
      ) : (
        <Header name={name} icon={icon} open={open} onToggle={() => setOpen(!open)} ctx={ctx} />
      )}
      {open && children}
    </div>
  );
}

function Tree({ ctx }: { ctx: Ctx }) {
  const gap = ctx.variant === 'today' ? 'gap-1.5' : 'gap-3';
  if (ctx.view === 'inbox') return <Inbox ctx={ctx} />;
  if (ctx.view === 'tag') return <Tags ctx={ctx} />;
  if (ctx.view === 'machine') {
    return (
      <div className="flex flex-col gap-4">
        {MACHINES.map((machine) => (
          <div key={machine} className="flex flex-col">
            <SectionHeading>{machine}</SectionHeading>
            <div className={`flex flex-col ${gap}`}>
              {PROJECTS.filter((p) => p.machine === machine).map((p) => (
                <ProjectGroup key={p.name} project={p} ctx={ctx} showMachine={false} />
              ))}
            </div>
          </div>
        ))}
      </div>
    );
  }
  return (
    <div className={`flex flex-col ${gap}`}>
      {PROJECTS.map((p) => (
        <ProjectGroup key={p.name} project={p} ctx={ctx} />
      ))}
    </div>
  );
}

function FooterButton({ icon, label }: { icon: string; label: string }) {
  return (
    <button
      type="button"
      className={`w-full h-7 flex items-center gap-2.5 pl-1.5 rounded-[7px] text-[13px] text-text-secondary hover:text-text-primary ${ROW_IDLE}`}
    >
      <Icon name={icon} className="w-3.5 h-3.5" />
      <span>{label}</span>
    </button>
  );
}

export function Sidebar({ variant, view, setView }: { variant: Variant; view: View; setView: (v: View) => void }) {
  const today = variant === 'today';
  const shownView: View = today ? (view === 'tag' ? 'tag' : 'project') : view;
  const ctx: Ctx = { variant, view: shownView };
  const chats = shownView !== 'inbox' && shownView !== 'tasks';
  return (
    <aside
      className="h-full shrink-0 flex flex-col"
      style={
        {
          '--sidebar-bg': 'color-mix(in srgb, var(--color-surface) 22%, var(--color-background))',
          width: 264,
          background: 'var(--sidebar-bg)',
        } as CSSProperties
      }
    >
      <div className="h-[72px] shrink-0 flex items-center justify-end gap-0.5 px-2.5">
        <div className="flex items-center shrink-0">
          <button type="button" className={ARROW}>
            <Icon name="caret-left" />
          </button>
          <button type="button" className={ARROW}>
            <Icon name="caret-right" />
          </button>
        </div>
        <button type="button" className={HEADER_BUTTON}>
          <Icon name="magnifying-glass" />
        </button>
        <button type="button" className={HEADER_BUTTON}>
          <Icon name="sidebar-simple" />
        </button>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden px-2.5 pt-1 pb-4 flex flex-col [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {(variant === 'A' || variant === 'B') && (
          <div className="flex pl-1 pb-3">
            <ViewPicker view={view} setView={setView} placement="bottom-start" />
          </div>
        )}
        {today ? (
          <>
            <ChatGroup ctx={ctx} />
            <TodayTabs view={view} setView={setView} />
            <Tree ctx={ctx} />
          </>
        ) : (
          <div key={shownView} className="flex flex-col gap-3">
            {chats && <ChatGroup ctx={ctx} />}
            <Tree ctx={ctx} />
          </div>
        )}
      </div>

      {variant === 'C' ? (
        <div className="shrink-0 px-2.5 pt-2 pb-3 pane-seam-top flex items-center">
          <ViewPicker view={view} setView={setView} placement="top-start" />
          <span className="flex-1" />
          <button type="button" aria-label="Add project" className={ROW_BUTTON}>
            <Icon name="plus" className="w-3.5 h-3.5" />
          </button>
          <button type="button" aria-label="Settings" className={ROW_BUTTON}>
            <Icon name="gear" className="w-3.5 h-3.5" />
          </button>
        </div>
      ) : (
        <div className="shrink-0 px-2.5 pt-2 pb-3 pane-seam-top">
          <FooterButton icon="plus" label="Add project" />
          <FooterButton icon="gear" label="Settings" />
        </div>
      )}
    </aside>
  );
}
