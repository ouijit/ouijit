import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './mock.css';
import { ContentArrows, Sidebar, type View } from './sidebar';
import { CHATS, MACHINES, ROWS, SELECTED } from './data';
import { AUTO, TRIG, PART, PINNED_INBOX, STATE, STEP, THEME, go, type Part } from './mockState';
import { ChatFlow } from './chat';
import { RunTranscript, AutomationPage, runOf, automationById } from './page';
import { MockSheet } from './sheet';
import { SHEET } from './mockState';

const VIEW_FOR: Record<Part, View> = {
  row: 'projects',
  view: 'automations',
  machines: 'machines',
  page: 'automations',
  inbox: 'inbox',
  chat: 'projects',
  sheet: 'automations',
};

function Radios({ name, legend, value, options }: { name: string; legend: string; value: string; options: [string, string][] }) {
  return (
    <fieldset>
      <legend>{legend}</legend>
      {options.map(([v, label]) => (
        <label key={v}>
          <input type="radio" name={name} checked={value === v} onChange={() => go({ [name]: v, ...(name === 'part' ? { state: null, run: null, step: null, pin: null, a: null } : name === 'a' ? { run: null, t: null } : {}) })} />
          {label}
        </label>
      ))}
    </fieldset>
  );
}

/** Mock chrome, outside the app window. */
function Toolbar() {
  return (
    <div className="mock-toolbar">
      <span style={{ color: '#999' }}>Mock</span>
      <Radios
        name="part"
        legend="Show"
        value={PART}
        options={[
          ['row', 'Row under its project'],
          ['view', 'Automations view'],
          ['machines', 'Machines view'],
          ['page', 'Automation page'],
          ['inbox', 'Inbox'],
          ['chat', 'Made in Chat'],
          ['sheet', 'New automation sheet'],
        ]}
      />
      {PART === 'sheet' && (
        <Radios
          name="sheet"
          legend="Sheet"
          value={SHEET}
          options={[
            ['both', 'Command and instructions'],
            ['command', 'Command only'],
            ['empty', 'Empty'],
          ]}
        />
      )}
      {PART === 'page' && (
        <Radios
          name="a"
          legend="Automation"
          value={AUTO}
          options={[
            ['a-disk', 'Disk space: command only'],
            ['a-cicheck', 'Fix red main: command, then agent'],
            ['a-pr', 'Review meza PRs: schedule and event'],
            ['a-ci', 'Watch CI on main: every 5 minutes'],
            ['a-brief', 'Morning brief: daily at 8:00'],
            ['a-inbox', 'File ~/Inbox: endpoint, keeps fswatch running'],
            ['a-threads', 'Social threads: endpoint, keeps a poll script running'],
            ['a-payments', 'Failed payments: endpoint with a URL'],
            ['a-handoff', 'Review handoff: event, a task moves'],
            ['a-asks', 'Safe asks: event, a chat asks'],
            ['a-hooks', 'Hook failures: event, a hook fails'],
            ['a-reviews', 'Follow up on reviews: event, a PR changes'],
          ]}
        />
      )}
      {PART === 'page' && (
        <Radios
          name="t"
          legend="Triggers"
          value={TRIG ?? ''}
          options={[
            ['', 'As listed'],
            ['add', 'Add trigger'],
            ['schedule', 'New schedule'],
            ['event', 'New Ouijit event'],
            ['endpoint', 'New endpoint'],
            ['edit', 'Editing the first'],
          ]}
        />
      )}
      <Radios
        name="state"
        legend="Review meza PRs"
        value={STATE}
        options={[
          ['active', 'Active'],
          ['running', 'Running'],
          ['paused', 'Paused'],
          ['degraded', 'Degraded'],
          ['failed', 'Failed'],
        ]}
      />
      <Radios
        name="pin"
        legend="File ~/Inbox"
        value={PINNED_INBOX ? '1' : '0'}
        options={[
          ['1', 'Pinned'],
          ['0', 'Not pinned'],
        ]}
      />
      {PART === 'chat' && (
        <Radios
          name="step"
          legend="Chat"
          value={STEP}
          options={[
            ['draft', 'Draft'],
            ['created', 'Created'],
          ]}
        />
      )}
      <Radios
        name="theme"
        legend="Theme"
        value={THEME}
        options={[
          ['dark', 'Dark'],
          ['light', 'Light'],
        ]}
      />
    </div>
  );
}

function MainArea() {
  if (PART === 'chat') return <ChatMain />;
  const automation = automationById(SELECTED);
  const run = automation && runOf(automation);
  const title =
    automation?.title ??
    [...CHATS, ...ROWS, ...ROWS.flatMap((r) => r.sessions ?? [])].find((x) => x.id === SELECTED)?.title ??
    '';
  return (
    <div className="flex-1 min-w-0 flex flex-col">
      <div className="h-[72px] shrink-0 flex items-center gap-2 pl-4 pr-4">
        <ContentArrows />
        <span className="ml-1.5 flex-1 min-w-0 truncate text-[14px] font-semibold">
          {title}
          {run && <span className="ml-2 font-normal text-text-tertiary">{run.at}</span>}
        </span>
      </div>
      {automation && !run && (
        <div className="flex-1 min-h-0" data-automation-page>
          <AutomationPage a={automation} />
        </div>
      )}
      {(!automation || run) && (
        <div className="flex-1 min-h-0 px-4 pb-4 flex">
          <div className="flex-1 min-w-0 rounded-[14px] glass-bevel border border-bezel-panel bg-terminal-bg">
            {run && <RunTranscript run={run} />}
          </div>
        </div>
      )}
    </div>
  );
}

function ChatMain() {
  return (
    <div className="flex-1 min-w-0 flex flex-col">
      <div className="h-[72px] shrink-0 flex items-center gap-2 pl-4 pr-4">
        <ContentArrows />
        <span className="ml-1.5 flex-1 min-w-0 truncate text-[14px] font-semibold">Running the week</span>
      </div>
      <div className="flex-1 min-h-0 px-4 pb-4 flex">
        <div className="flex-1 min-w-0 rounded-[14px] glass-bevel border border-bezel-panel bg-terminal-bg">
          <ChatFlow />
        </div>
      </div>
    </div>
  );
}

function App() {
  const [view, setView] = useState<View>(VIEW_FOR[PART]);
  const [menu, setMenu] = useState<string | null>(null);
  useEffect(() => {
    if (THEME === 'light') document.documentElement.dataset.theme = 'light';
    else delete document.documentElement.dataset.theme;
  }, []);
  return (
    <>
      <Toolbar />
      <div className="mock-stage">
        <div className="app-window" style={{ width: 1100, height: 940 }}>
          <div className="app-window-lights" aria-hidden="true">
            <span style={{ background: '#ff5c60' }} />
            <span style={{ background: '#fac800' }} />
            <span style={{ background: '#35c759' }} />
          </div>
          <div className="relative flex h-full min-h-0">
            <Sidebar view={view} setView={setView} world={{ machines: MACHINES, tagged: true }} menu={menu} setMenu={setMenu} />
            <div className="pane-seam relative z-[1] w-px shrink-0 -ml-px" />
            <MainArea />
          </div>
          {PART === 'sheet' && <MockSheet />}
        </div>
      </div>
    </>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
