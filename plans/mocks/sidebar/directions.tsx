import { Fragment, type ReactNode } from 'react';
import {
  ATTENTION_LABEL,
  ATTENTION_ORDER,
  HOME_CHATS,
  ITEMS,
  LANE_LABEL,
  MACHINES,
  PROJECTS,
  attentionOf,
  isWorking,
  itemsIn,
  laneOf,
  needsYou,
  type Item,
  type Lane,
  type Project,
} from './data';
import {
  Caret,
  Count,
  DIM,
  FadeLine,
  Icon,
  InboxRow,
  MachineChip,
  Pill,
  ProjectTile,
  ROW,
  ROW_IDLE,
  ROW_SELECTED,
  Row,
  SectionLabel,
  SidebarHeader,
  StageGlyph,
  StatusGlyph,
  TodoRow,
  TodoStackGlyph,
  ViewSwitch,
  type ViewOption,
} from './parts';

export type View = 'project' | 'inbox' | 'machine' | 'tasks' | 'status';

const NEEDS = needsYou().filter((i) => attentionOf(i) !== 'review').length;

const VIEWS: ViewOption[] = [
  { id: 'project', icon: 'folders', label: 'Projects' },
  { id: 'inbox', icon: 'tray', label: 'Inbox', badge: NEEDS },
  { id: 'machine', icon: 'hard-drives', label: 'Machines' },
  { id: 'tasks', icon: 'list-checks', label: 'Tasks' },
  { id: 'status', icon: 'squares-four', label: 'Status' },
];

const rank = (i: Item) => {
  const a = attentionOf(i);
  if (a && a !== 'review') return ATTENTION_ORDER.indexOf(a);
  if (isWorking(i)) return 4;
  if (a === 'review') return 5;
  return 6;
};
const byRank = (a: Item, b: Item) => rank(a) - rank(b) || a.ago - b.ago;
const DAY = 1440;

function needsIn(projectId: string) {
  return itemsIn(projectId).filter((i) => {
    const a = attentionOf(i);
    return a && a !== 'review';
  }).length;
}
function workingIn(projectId: string) {
  return itemsIn(projectId).filter(isWorking).length;
}

function Scroll({ children }: { children: ReactNode }) {
  return (
    <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden px-2.5 pb-4 flex flex-col [scrollbar-width:none] [mask-image:linear-gradient(to_bottom,black_calc(100%-32px),transparent)]">
      {children}
    </div>
  );
}

function ProjectSummary({ project, open }: { project: Project; open: boolean }) {
  const needs = needsIn(project.id);
  const working = workingIn(project.id);
  return (
    <span className="shrink-0 flex items-center gap-1.5">
      {working > 0 && <StatusGlyph status="thinking" />}
      {needs > 0 && <Count n={needs} tone="accent" />}
      {!open && needs === 0 && project.todo > 0 && (
        <span className="font-mono text-[10.5px] text-text-tertiary tabular-nums">{project.todo}</span>
      )}
    </span>
  );
}

function ProjectHeader({
  project,
  open,
  sticky = true,
  showMachine = true,
  summary,
}: {
  project: Project;
  open: boolean;
  sticky?: boolean;
  showMachine?: boolean;
  summary?: ReactNode;
}) {
  return (
    <div className={`${sticky ? 'sb-sticky' : ''} h-7 flex items-center gap-1.5 pl-0.5 pr-2 rounded-[7px] ${ROW_IDLE}`}>
      <Caret open={open} />
      <ProjectTile project={project} />
      <FadeLine
        className="flex-1 text-[13px] font-medium"
        style={{ color: project.unknown ? 'var(--color-text-secondary)' : 'var(--color-text-primary)' }}
      >
        {project.name}
      </FadeLine>
      {showMachine && project.machine !== 'local' && <MachineChip name={project.machine} />}
      {summary ?? <ProjectSummary project={project} open={open} />}
    </div>
  );
}

function OlderRow({ n, indent = 0 }: { n: number; indent?: number }) {
  return (
    <div className={`${ROW} ${ROW_IDLE} text-text-tertiary`} style={indent ? { paddingLeft: 8 + indent } : undefined}>
      <span className="w-3.5 flex justify-center shrink-0">
        <Icon name="dots-three" className="w-3.5 h-3.5" />
      </span>
      <span className="flex-1">{n} older</span>
    </div>
  );
}

/** A task's sessions get their own rows only when there is more than one to tell apart. */
function ItemWithSessions({ item, showProject = false }: { item: Item; showProject?: boolean }) {
  return (
    <>
      <Row item={item} showProject={showProject} detail />
      {item.sessions.length > 1 &&
        item.sessions.map((s) => {
          const child: Item = {
            id: `${item.id}-${s.label}`,
            kind: s.kind === 'terminal' ? 'terminal' : 'chat',
            title: s.label,
            sessions: [s],
            ago: item.ago,
          };
          return (
            <div
              key={s.label}
              className={`${ROW} ${ROW_IDLE} h-6 text-[12.5px]`}
              style={{ paddingLeft: 30 }}
            >
              <Icon
                name={s.kind === 'chat' ? 'chat-circle' : 'terminal-window'}
                className="w-3 h-3"
                style={{ color: 'color-mix(in srgb, var(--color-ink) 40%, transparent)' }}
              />
              <span className={`flex-1 truncate ${s.kind !== 'chat' ? 'font-mono text-[11.5px]' : ''}`} style={{ color: DIM }}>
                {s.label}
              </span>
              <MiniMark item={child} />
            </div>
          );
        })}
    </>
  );
}

function MiniMark({ item }: { item: Item }) {
  const a = attentionOf(item);
  if (a === 'approval') return <span className="w-2 h-2 rounded-full shrink-0 bg-claude" />;
  if (a === 'failed') return <span className="w-2 h-2 rounded-full shrink-0 bg-error" />;
  if (a === 'finished') return <StatusGlyph status="ready" unread />;
  if (isWorking(item)) return <StatusGlyph status="thinking" />;
  return null;
}

function ProjectBody({ project, tasksOnly = false, indent = 0 }: { project: Project; tasksOnly?: boolean; indent?: number }) {
  const all = itemsIn(project.id)
    .filter((i) => !tasksOnly || i.kind === 'task')
    .sort(byRank);
  const fresh = all.filter((i) => rank(i) < 6 || i.ago < DAY);
  const older = all.length - fresh.length;
  return (
    <div className="flex flex-col" style={{ paddingLeft: indent }}>
      {project.todo > 0 && <TodoRow n={project.todo} />}
      {fresh.map((i) => (tasksOnly ? <Row key={i.id} item={i} detail /> : <ItemWithSessions key={i.id} item={i} />))}
      {older > 0 && <OlderRow n={older} />}
    </div>
  );
}

function UnknownProject({ project, showMachine = true }: { project: Project; showMachine?: boolean }) {
  return (
    <div className="flex flex-col">
      <ProjectHeader
        project={project}
        open
        showMachine={showMachine}
        summary={
          <button type="button" className="shrink-0 h-5 px-2 rounded-full text-[11px] font-medium bg-ink/[0.07] text-text-primary">
            Add
          </button>
        }
      />
      {itemsIn(project.id).map((i) => (
        <Row key={i.id} item={i} detail />
      ))}
    </div>
  );
}

function ChatGroup({ open = true }: { open?: boolean }) {
  return (
    <div className="flex flex-col">
      <div className={`sb-sticky h-7 flex items-center gap-1.5 pl-0.5 pr-2 rounded-[7px] ${ROW_IDLE}`}>
        <Caret open={open} />
        <span className="w-4 h-4 flex items-center justify-center shrink-0 text-text-secondary">
          <Icon name="chat-circle" className="w-4 h-4" />
        </span>
        <span className="flex-1 text-[13px] font-medium">Chat</span>
        <StatusGlyph status="thinking" />
        <Count n={1} tone="accent" />
      </div>
      {open && HOME_CHATS.map((i) => <Row key={i.id} item={i} detail />)}
    </div>
  );
}

const OPEN_A = new Set(['ouijit', 'meza', 'amulet', 'odd-jobs']);

/* ---------- A: Refined tree ---------- */

function AProjects() {
  return (
    <div className="flex flex-col gap-2">
      <ChatGroup />
      {PROJECTS.map((p) =>
        p.unknown ? (
          <UnknownProject key={p.id} project={p} />
        ) : (
          <div key={p.id} className="flex flex-col">
            <ProjectHeader project={p} open={OPEN_A.has(p.id)} />
            {OPEN_A.has(p.id) && <ProjectBody project={p} />}
          </div>
        ),
      )}
    </div>
  );
}

function InboxByReason({ actions = true }: { actions?: boolean }) {
  const items = needsYou();
  return (
    <div className="flex flex-col gap-2">
      {ATTENTION_ORDER.map((a) => {
        const group = items.filter((i) => attentionOf(i) === a);
        if (!group.length) return null;
        return (
          <div key={a} className="flex flex-col">
            <SectionLabel right={<span className="font-mono text-[10.5px] text-text-tertiary">{group.length}</span>}>
              {ATTENTION_LABEL[a]}
            </SectionLabel>
            {group.map((i) => (
              <InboxRow key={i.id} item={i} actions={actions && i.id === 't660'} />
            ))}
          </div>
        );
      })}
    </div>
  );
}

function MachineHeader({ name, detail }: { name: string; detail: string }) {
  return (
    <div className="sb-sticky h-8 flex items-center gap-2 pl-2 pr-2">
      <Icon name={name === 'This Mac' ? 'desktop' : 'hard-drives'} className="w-4 h-4 text-text-secondary" />
      <span className="text-[13px] font-semibold">{name}</span>
      <span className="flex-1" />
      <span className="flex items-center gap-1.5 text-[11px] text-text-tertiary">
        <span className="w-1.5 h-1.5 rounded-full bg-status-ready" />
        {detail}
      </span>
    </div>
  );
}

function machineDetail(machineId: string) {
  const working = ITEMS.filter((i) => PROJECTS.find((p) => p.id === i.project)?.machine === machineId && isWorking(i)).length;
  return `${working} working`;
}

function AMachines() {
  return (
    <div className="flex flex-col gap-3">
      {MACHINES.map((m) => (
        <div key={m.id} className="flex flex-col gap-1">
          <MachineHeader name={m.name} detail={machineDetail(m.id)} />
          {PROJECTS.filter((p) => p.machine === m.id).map((p) => {
            const live = itemsIn(p.id).filter((i) => rank(i) < 5).sort(byRank);
            const rest = itemsIn(p.id).length - live.length;
            return p.unknown ? (
              <UnknownProject key={p.id} project={p} showMachine={false} />
            ) : (
              <div key={p.id} className="flex flex-col">
                <ProjectHeader project={p} open={live.length > 0} sticky={false} showMachine={false} />
                {live.map((i) => (
                  <Row key={i.id} item={i} detail />
                ))}
                {live.length > 0 && rest > 0 && <OlderRow n={rest} />}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

function ATasks() {
  return (
    <div className="flex flex-col gap-2">
      {PROJECTS.filter((p) => !p.unknown).map((p) => {
        const open = itemsIn(p.id).some((i) => i.kind === 'task');
        return (
          <div key={p.id} className="flex flex-col">
            <ProjectHeader project={p} open={open} />
            {open && <ProjectBody project={p} tasksOnly />}
          </div>
        );
      })}
    </div>
  );
}

/* ---------- Status lanes, shared ---------- */

const LANES: Lane[] = ['needs', 'working', 'review', 'idle'];

function LaneGlyph({ lane }: { lane: Lane }) {
  if (lane === 'needs') return <span className="w-2 h-2 rounded-full shrink-0 bg-claude" />;
  if (lane === 'working') return <StatusGlyph status="thinking" />;
  if (lane === 'review') return <StageGlyph status="in_review" />;
  return <StageGlyph status="in_progress" />;
}

function LaneHeader({ lane, n, open = true }: { lane: Lane | 'todo'; n: number; open?: boolean }) {
  return (
    <div className={`sb-sticky h-7 flex items-center gap-2 pl-0.5 pr-2 rounded-[7px] ${ROW_IDLE}`}>
      <Caret open={open} />
      <span className="w-3.5 flex items-center justify-center shrink-0">
        {lane === 'todo' ? <TodoStackGlyph /> : <LaneGlyph lane={lane} />}
      </span>
      <span className="flex-1 text-[13px] font-medium">{lane === 'todo' ? 'To do' : LANE_LABEL[lane]}</span>
      <span className="font-mono text-[10.5px] text-text-tertiary tabular-nums">{n}</span>
    </div>
  );
}

function StackedTiles({ ids }: { ids: string[] }) {
  const uniq = [...new Set(ids)];
  return (
    <span className="flex items-center shrink-0">
      {uniq.slice(0, 5).map((id, i) => {
        const p = PROJECTS.find((x) => x.id === id)!;
        return (
          <span key={id} style={{ marginLeft: i ? -4 : 0, borderRadius: 5, boxShadow: '0 0 0 1.5px var(--sidebar-bg)' }}>
            <ProjectTile project={p} size={14} />
          </span>
        );
      })}
    </span>
  );
}

function Lanes({
  tasksOnly = false,
  needsAsInbox = false,
  collapsed = ['idle'],
}: {
  tasksOnly?: boolean;
  needsAsInbox?: boolean;
  collapsed?: Lane[];
}) {
  const pool = ITEMS.filter((i) => !tasksOnly || i.kind === 'task');
  const todo = PROJECTS.reduce((n, p) => n + p.todo, 0);
  return (
    <div className="flex flex-col gap-2">
      {LANES.map((lane) => {
        const items = pool.filter((i) => laneOf(i) === lane).sort(byRank);
        const open = !collapsed.includes(lane);
        return (
          <div key={lane} className="flex flex-col">
            <LaneHeader lane={lane} n={items.length} open={open} />
            {open &&
              items.map((i) =>
                needsAsInbox && lane === 'needs' ? (
                  <InboxRow key={i.id} item={i} />
                ) : (
                  <Row key={i.id} item={i} showProject detail />
                ),
              )}
            {!open && (
              <div className={`${ROW} ${ROW_IDLE}`} style={{ paddingLeft: 30 }}>
                <StackedTiles ids={items.map((i) => i.project ?? 'ouijit').filter(Boolean)} />
                <span className="flex-1 truncate text-text-tertiary">
                  {items
                    .slice(0, 2)
                    .map((i) => i.title)
                    .join(', ')}
                  {items.length > 2 ? '…' : ''}
                </span>
              </div>
            )}
          </div>
        );
      })}
      <div className="flex flex-col">
        <LaneHeader lane="todo" n={todo} open={false} />
        <div className={`${ROW} ${ROW_IDLE}`} style={{ paddingLeft: 30 }}>
          <StackedTiles ids={PROJECTS.filter((p) => p.todo).map((p) => p.id)} />
          <span className="flex-1 truncate text-text-tertiary">across {PROJECTS.filter((p) => p.todo).length} projects</span>
        </div>
      </div>
    </div>
  );
}

export function DirectionA({ view, setView }: { view: View; setView: (v: View) => void }) {
  return (
    <SidebarShell>
      <div className="px-2.5 pb-2.5 shrink-0">
        <ViewSwitch options={VIEWS} value={view} onChange={(v) => setView(v as View)} />
      </div>
      <Scroll>
        {view === 'project' && <AProjects />}
        {view === 'inbox' && <InboxByReason />}
        {view === 'machine' && <AMachines />}
        {view === 'tasks' && <ATasks />}
        {view === 'status' && <Lanes />}
      </Scroll>
    </SidebarShell>
  );
}

/* ---------- B: Inbox first ---------- */

function MoreRow({ children }: { children: ReactNode }) {
  return (
    <div className={`${ROW} ${ROW_IDLE} text-text-secondary`} style={{ paddingLeft: 30 }}>
      <span className="flex-1">{children}</span>
    </div>
  );
}

function summaryText(p: Project) {
  const parts: string[] = [];
  const w = workingIn(p.id);
  if (w) parts.push(`${w} working`);
  const r = itemsIn(p.id).filter((i) => i.stage === 'in_review').length;
  if (r) parts.push(`${r} in review`);
  if (p.todo) parts.push(`${p.todo} to do`);
  return parts.join(' · ');
}

function CollapsedProject({ project, groupBy }: { project: Project; groupBy?: 'machine' }) {
  const needs = needsIn(project.id);
  return (
    <div className={`h-[42px] flex items-center gap-2.5 pl-2 pr-2 rounded-[9px] ${ROW_IDLE}`}>
      <ProjectTile project={project} size={22} />
      <div className="flex-1 min-w-0 flex flex-col">
        <span className="flex items-center gap-1.5 min-w-0">
          <FadeLine className="text-[13px] font-medium leading-[17px]">{project.name}</FadeLine>
          {groupBy !== 'machine' && project.machine !== 'local' && <MachineChip name={project.machine} />}
        </span>
        <FadeLine className="text-[11.5px] leading-[15px] text-text-tertiary">
          {project.unknown ? 'Not added' : summaryText(project) || 'Nothing open'}
        </FadeLine>
      </div>
      {workingIn(project.id) > 0 && <StatusGlyph status="thinking" />}
      {needs > 0 && <Count n={needs} tone="accent" />}
    </div>
  );
}

function BLower({ view }: { view: View }) {
  if (view === 'status') return <Lanes collapsed={['idle', 'needs']} />;
  if (view === 'tasks')
    return (
      <div className="flex flex-col">
        {ITEMS.filter((i) => i.kind === 'task' && !attentionOf(i))
          .sort(byRank)
          .map((i) => (
            <Row key={i.id} item={i} showProject />
          ))}
        <TodoRow n={PROJECTS.reduce((n, p) => n + p.todo, 0)} />
      </div>
    );
  if (view === 'machine')
    return (
      <div className="flex flex-col gap-2">
        {MACHINES.map((m) => (
          <div key={m.id} className="flex flex-col">
            <MachineHeader name={m.name} detail={machineDetail(m.id)} />
            {PROJECTS.filter((p) => p.machine === m.id).map((p) => (
              <CollapsedProject key={p.id} project={p} groupBy="machine" />
            ))}
          </div>
        ))}
      </div>
    );
  return (
    <div className="flex flex-col">
      {PROJECTS.map((p) =>
        p.id === 'ouijit' ? (
          <div key={p.id} className="flex flex-col">
            <CollapsedProject project={p} />
            <ProjectBody project={p} indent={10} />
          </div>
        ) : (
          <CollapsedProject key={p.id} project={p} />
        ),
      )}
    </div>
  );
}

const B_LOWER: ViewOption[] = [
  { id: 'project', icon: 'folders', label: 'Projects' },
  { id: 'machine', icon: 'hard-drives', label: 'Machines' },
  { id: 'tasks', icon: 'list-checks', label: 'Tasks' },
  { id: 'status', icon: 'squares-four', label: 'Status' },
];

export function DirectionB({ view, setView }: { view: View; setView: (v: View) => void }) {
  const needs = needsYou();
  const cleared = ITEMS.filter((i) => !attentionOf(i) && !isWorking(i) && i.sessions.length && i.ago < 600).slice(0, 4);
  if (view === 'inbox') {
    return (
      <SidebarShell>
        <div className="px-2.5 pb-2.5 shrink-0 flex items-center gap-2">
          <button
            type="button"
            onClick={() => setView('project')}
            className="h-7 pl-1 pr-2 flex items-center gap-1 rounded-[7px] text-[13px] text-text-secondary hover:bg-ink/5"
          >
            <Icon name="caret-left" className="w-3.5 h-3.5" />
            All
          </button>
          <span className="flex-1 text-[13px] font-semibold">Needs you</span>
          <Pill>Clear finished</Pill>
        </div>
        <Scroll>
          <InboxByReason />
          <div className="flex flex-col mt-3">
            <SectionLabel>Cleared today</SectionLabel>
            {cleared.map((i) => (
              <Row key={i.id} item={i} showProject />
            ))}
          </div>
        </Scroll>
      </SidebarShell>
    );
  }
  return (
    <SidebarShell>
      <Scroll>
        <div className="flex flex-col">
          <button type="button" onClick={() => setView('inbox')} className="w-full text-left">
            <SectionLabel
              right={
                <span className="flex items-center gap-1.5">
                  <Count n={NEEDS} tone="accent" />
                </span>
              }
            >
              Needs you
            </SectionLabel>
          </button>
          {needs.slice(0, 4).map((i) => (
            <InboxRow key={i.id} item={i} actions={i.id === 't660'} />
          ))}
          <MoreRow>{needs.length - 4} more</MoreRow>
        </div>
        <div className="flex flex-col mt-3">
          <SectionLabel>Pinned</SectionLabel>
          {ITEMS.filter((i) => i.pinned && i.id !== 't660')
            .concat(ITEMS.filter((i) => i.id === 't681'))
            .map((i) => (
              <Row key={i.id} item={i} showProject={Boolean(i.project)} />
            ))}
        </div>
        <div className="flex flex-col mt-3 gap-1">
          <div className="flex items-center gap-2 pl-0.5 h-8">
            <ViewSwitch options={B_LOWER} value={view} onChange={(v) => setView(v as View)} />
          </div>
          <BLower view={view} />
        </div>
      </Scroll>
    </SidebarShell>
  );
}

/* ---------- C: Project rail ---------- */

function RailButton({
  selected,
  children,
  badge,
  dot,
  label,
  onClick,
}: {
  selected?: boolean;
  children: ReactNode;
  badge?: number;
  dot?: 'working' | 'failed';
  label: string;
  onClick?: () => void;
}) {
  return (
    <span className="relative flex items-center">
      {selected && <span className="absolute -left-[10px] w-[3px] h-5 rounded-r-full bg-text-primary" />}
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={onClick}
      className={`relative w-10 h-10 flex items-center justify-center rounded-[11px] transition-colors duration-150 ${
        selected ? 'bg-ink/[0.1] text-text-primary' : 'text-text-secondary hover:bg-ink/[0.06] hover:text-text-primary'
      }`}
    >
      {children}
      {badge ? (
        <span
          className="absolute -top-0.5 -right-0.5 min-w-[17px] h-[17px] px-1 rounded-full bg-accent text-accent-ink text-[10.5px] font-semibold flex items-center justify-center tabular-nums"
          style={{ boxShadow: '0 0 0 2px var(--sidebar-bg)' }}
        >
          {badge}
        </span>
      ) : dot ? (
        <span className="absolute bottom-0 right-0 p-[2px] rounded-full" style={{ background: 'var(--sidebar-bg)' }}>
          {dot === 'working' ? <StatusGlyph status="thinking" /> : <span className="block w-2 h-2 rounded-full bg-error" />}
        </span>
      ) : null}
    </button>
    </span>
  );
}

function Rail({ selected, onSelect }: { selected: string; onSelect: (v: View, scope?: string) => void }) {
  const local = PROJECTS.filter((p) => p.machine === 'local');
  const remote = PROJECTS.filter((p) => p.machine !== 'local');
  const projectButton = (p: Project) => (
    <RailButton
      key={p.id}
      label={p.name}
      selected={selected === p.id}
      badge={needsIn(p.id) || undefined}
      dot={workingIn(p.id) ? 'working' : undefined}
      onClick={() => onSelect('project', p.id)}
    >
      <ProjectTile project={p} size={28} />
    </RailButton>
  );
  return (
    <div className="w-[60px] shrink-0 flex flex-col items-center gap-1.5 pt-0.5 pb-3">
      <RailButton label="Inbox" selected={selected === 'inbox'} badge={NEEDS} onClick={() => onSelect('inbox')}>
        <Icon name="tray" className="w-5 h-5" />
      </RailButton>
      <RailButton label="Tasks" selected={selected === 'tasks'} onClick={() => onSelect('tasks')}>
        <Icon name="list-checks" className="w-5 h-5" />
      </RailButton>
      <RailButton label="Status" selected={selected === 'status'} onClick={() => onSelect('status')}>
        <Icon name="squares-four" className="w-5 h-5" />
      </RailButton>
      <div className="w-6 h-px bg-ink/10 my-1" />
      {local.map(projectButton)}
      <div className="w-6 h-px bg-ink/10 my-1" />
      <RailButton label="night-shift" selected={selected === 'night-shift'} onClick={() => onSelect('machine')}>
        <Icon name="hard-drives" className="w-5 h-5" />
      </RailButton>
      {remote.map(projectButton)}
      <span className="flex-1" />
      <RailButton label="Add project">
        <Icon name="plus" className="w-5 h-5" />
      </RailButton>
    </div>
  );
}

function ScopeHeader({ title, tile, chip, actions = true }: { title: string; tile?: ReactNode; chip?: ReactNode; actions?: boolean }) {
  return (
    <div className="h-9 shrink-0 flex items-center gap-2 pl-2 pr-1 mb-1">
      {tile}
      <span className="text-[15px] font-semibold truncate">{title}</span>
      {chip}
      <span className="flex-1" />
      {actions && (
        <>
          <button type="button" aria-label="Board" className="w-6 h-6 flex items-center justify-center rounded-md text-text-secondary hover:bg-ink/10">
            <Icon name="kanban" className="w-3.5 h-3.5" />
          </button>
          <button type="button" aria-label="New task" className="w-6 h-6 flex items-center justify-center rounded-md text-text-secondary hover:bg-ink/10">
            <Icon name="plus" className="w-3.5 h-3.5" />
          </button>
        </>
      )}
    </div>
  );
}

function KindSections({ project }: { project: Project }) {
  const items = itemsIn(project.id);
  const tasks = items.filter((i) => i.kind === 'task').sort(byRank);
  const chats = items.filter((i) => i.kind === 'chat');
  const terms = items.filter((i) => i.kind === 'terminal');
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col">
        <SectionLabel right={<span className="font-mono text-[10.5px] text-text-tertiary">{tasks.length}</span>}>Tasks</SectionLabel>
        {tasks.map((i) => (
          <ItemWithSessions key={i.id} item={i} />
        ))}
        {project.todo > 0 && <TodoRow n={project.todo} />}
      </div>
      {chats.length > 0 && (
        <div className="flex flex-col">
          <SectionLabel>Chats</SectionLabel>
          {chats.map((i) => (
            <Row key={i.id} item={i} />
          ))}
        </div>
      )}
      {terms.length > 0 && (
        <div className="flex flex-col">
          <SectionLabel>Terminals</SectionLabel>
          {terms.map((i) => (
            <Row key={i.id} item={i} />
          ))}
        </div>
      )}
    </div>
  );
}

function CInbox() {
  const items = needsYou();
  const groups = [...new Set(items.map((i) => i.project ?? ''))];
  return (
    <div className="flex flex-col gap-3">
      {groups.map((g) => {
        const p = PROJECTS.find((x) => x.id === g);
        return (
          <div key={g} className="flex flex-col">
            <div className="h-[26px] flex items-center gap-2 pl-2 pr-1">
              {p ? (
                <ProjectTile project={p} size={14} />
              ) : (
                <Icon name="chat-circle" className="w-3.5 h-3.5 text-text-secondary" />
              )}
              <span className="text-[11.5px] font-semibold text-text-secondary">{p?.name ?? 'Chat'}</span>
              {p && p.machine !== 'local' && <MachineChip name={p.machine} />}
            </div>
            {items
              .filter((i) => (i.project ?? '') === g)
              .map((i) => (
                <InboxRow key={i.id} item={i} showProject={false} actions={i.id === 't660'} />
              ))}
          </div>
        );
      })}
    </div>
  );
}

function CMachine() {
  return (
    <div className="flex flex-col gap-3">
      <div className="mx-0.5 px-3 py-2.5 rounded-[12px] glass-bevel relative border border-bezel bg-background-secondary flex flex-col gap-1">
        <span className="flex items-center gap-1.5 text-[12px] text-text-secondary">
          <span className="w-1.5 h-1.5 rounded-full bg-status-ready" />
          Connected · Ubuntu 24.04
        </span>
        <span className="text-[12px] text-text-tertiary">{machineDetail('night-shift')} · 1 waiting</span>
      </div>
      {PROJECTS.filter((p) => p.machine === 'night-shift').map((p) =>
        p.unknown ? (
          <UnknownProject key={p.id} project={p} showMachine={false} />
        ) : (
          <div key={p.id} className="flex flex-col">
            <ProjectHeader project={p} open showMachine={false} sticky={false} />
            <ProjectBody project={p} />
          </div>
        ),
      )}
    </div>
  );
}

function CTasks() {
  const tasks = ITEMS.filter((i) => i.kind === 'task');
  return (
    <div className="flex flex-col gap-3">
      {(['in_progress', 'in_review'] as const).map((stage) => (
        <div key={stage} className="flex flex-col">
          <SectionLabel right={<span className="font-mono text-[10.5px] text-text-tertiary">{tasks.filter((t) => t.stage === stage).length}</span>}>
            {stage === 'in_progress' ? 'In progress' : 'In review'}
          </SectionLabel>
          {tasks
            .filter((t) => t.stage === stage)
            .sort(byRank)
            .map((t) => (
              <Row key={t.id} item={t} showProject detail />
            ))}
        </div>
      ))}
      <div className="flex flex-col">
        <SectionLabel>To do</SectionLabel>
        {PROJECTS.filter((p) => p.todo).map((p) => (
          <div key={p.id} className={`${ROW} ${ROW_IDLE}`}>
            <ProjectTile project={p} size={14} />
            <span className="flex-1 truncate" style={{ color: DIM }}>
              {p.name}
            </span>
            <Count n={p.todo} />
          </div>
        ))}
      </div>
    </div>
  );
}

export function DirectionC({ view, setView }: { view: View; setView: (v: View) => void }) {
  const selected = view === 'project' ? 'ouijit' : view === 'machine' ? 'night-shift' : view;
  const ouijit = PROJECTS[0];
  return (
    <SidebarShell width={330}>
      <div className="flex flex-1 min-h-0">
        <Rail selected={selected} onSelect={(v) => setView(v)} />
        <div className="w-px shrink-0 bg-ink/[0.06] mb-3" />
        <div className="flex-1 min-w-0 flex flex-col">
          <div className="px-2.5 shrink-0">
            {view === 'project' && <ScopeHeader title="ouijit" tile={<ProjectTile project={ouijit} size={20} />} />}
            {view === 'inbox' && <ScopeHeader title="Inbox" actions={false} chip={<Count n={NEEDS} tone="accent" />} />}
            {view === 'machine' && (
              <ScopeHeader title="night-shift" actions={false} tile={<Icon name="hard-drives" className="w-5 h-5 text-text-secondary" />} />
            )}
            {view === 'tasks' && <ScopeHeader title="Tasks" actions={false} />}
            {view === 'status' && <ScopeHeader title="Status" actions={false} />}
          </div>
          <Scroll>
            {view === 'project' && <KindSections project={ouijit} />}
            {view === 'inbox' && <CInbox />}
            {view === 'machine' && <CMachine />}
            {view === 'tasks' && <CTasks />}
            {view === 'status' && <Lanes />}
          </Scroll>
        </div>
      </div>
    </SidebarShell>
  );
}

/* ---------- D: Status lanes ---------- */

const LANE_COLOR: Record<Lane, string> = {
  needs: 'var(--color-claude)',
  working: 'var(--color-status-thinking)',
  review: 'color-mix(in srgb, var(--color-ink) 45%, transparent)',
  idle: 'color-mix(in srgb, var(--color-ink) 16%, transparent)',
};

function LaneBar({ items }: { items: Item[] }) {
  const total = items.length || 1;
  return (
    <span className="flex h-1 w-12 shrink-0 rounded-full overflow-hidden gap-px bg-ink/[0.06]">
      {LANES.map((l) => {
        const n = items.filter((i) => laneOf(i) === l).length;
        return n ? <span key={l} style={{ width: `${(n / total) * 100}%`, background: LANE_COLOR[l] }} /> : null;
      })}
    </span>
  );
}

function DProjects() {
  return (
    <div className="flex flex-col gap-2">
      {PROJECTS.map((p) => {
        const items = itemsIn(p.id);
        const open = p.id === 'ouijit';
        return (
          <div key={p.id} className="flex flex-col">
            <ProjectHeader
              project={p}
              open={open}
              summary={
                <span className="flex items-center gap-2 shrink-0">
                  {needsIn(p.id) > 0 && <Count n={needsIn(p.id)} tone="accent" />}
                  <LaneBar items={items} />
                </span>
              }
            />
            {open &&
              LANES.map((lane) => {
                const inLane = items.filter((i) => laneOf(i) === lane).sort(byRank);
                if (!inLane.length) return null;
                return (
                  <Fragment key={lane}>
                    <div className="h-6 flex items-center gap-2 pl-[30px] text-[11px] font-semibold" style={{ color: 'var(--color-text-tertiary)' }}>
                      {LANE_LABEL[lane]}
                    </div>
                    {inLane.map((i) => (
                      <Row key={i.id} item={i} indent={14} detail />
                    ))}
                  </Fragment>
                );
              })}
            {open && <TodoRow n={p.todo} indent={14} />}
          </div>
        );
      })}
    </div>
  );
}

function DMachines() {
  return (
    <div className="flex flex-col gap-3">
      {MACHINES.map((m) => {
        const items = ITEMS.filter((i) => PROJECTS.find((p) => p.id === i.project)?.machine === m.id || (!i.project && m.id === 'local'));
        return (
          <div key={m.id} className="flex flex-col">
            <MachineHeader name={m.name} detail={machineDetail(m.id)} />
            {LANES.slice(0, 3).map((lane) => {
              const inLane = items.filter((i) => laneOf(i) === lane).sort(byRank);
              if (!inLane.length) return null;
              return (
                <Fragment key={lane}>
                  <div className="h-6 flex items-center gap-2 pl-2 text-[11px] font-semibold text-text-tertiary">{LANE_LABEL[lane]}</div>
                  {inLane.map((i) => (
                    <Row key={i.id} item={i} showProject />
                  ))}
                </Fragment>
              );
            })}
            <div className={`${ROW} ${ROW_IDLE} text-text-tertiary`}>
              <span className="w-3.5" />
              <span className="flex-1">{items.filter((i) => laneOf(i) === 'idle').length} idle</span>
            </div>
          </div>
        );
      })}
    </div>
  );
}

const D_VIEWS: ViewOption[] = [
  { id: 'status', icon: 'squares-four', label: 'Status' },
  { id: 'inbox', icon: 'tray', label: 'Inbox', badge: NEEDS },
  { id: 'project', icon: 'folders', label: 'Projects' },
  { id: 'machine', icon: 'hard-drives', label: 'Machines' },
  { id: 'tasks', icon: 'list-checks', label: 'Tasks' },
];

export function DirectionD({ view, setView }: { view: View; setView: (v: View) => void }) {
  return (
    <SidebarShell>
      <div className="px-2.5 pb-2.5 shrink-0">
        <ViewSwitch options={D_VIEWS} value={view} onChange={(v) => setView(v as View)} />
      </div>
      <Scroll>
        {view === 'status' && <Lanes />}
        {view === 'inbox' && <InboxByReason />}
        {view === 'project' && <DProjects />}
        {view === 'machine' && <DMachines />}
        {view === 'tasks' && <Lanes tasksOnly />}
      </Scroll>
    </SidebarShell>
  );
}

/* ---------- Shell ---------- */

export function SidebarShell({ children, width = 296 }: { children: ReactNode; width?: number }) {
  return (
    <div
      className="h-full flex flex-col shrink-0"
      style={
        {
          '--sidebar-bg': 'color-mix(in srgb, var(--color-surface) 22%, var(--color-background))',
          width,
          background: 'var(--sidebar-bg)',
        } as React.CSSProperties
      }
    >
      <SidebarHeader />
      {children}
      <div className="shrink-0 px-2.5 pt-2 pb-3 pane-seam-top flex items-center gap-1">
        <button type="button" className="h-7 flex items-center gap-2.5 pl-1.5 pr-2 rounded-[7px] text-[13px] text-text-secondary hover:bg-ink/5">
          <Icon name="gear" className="w-3.5 h-3.5" />
          Settings
        </button>
      </div>
    </div>
  );
}

export { ROW_SELECTED };
