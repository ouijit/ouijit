import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './mock.css';
import { Sidebar, type Variant, type View } from './sidebar';
import { ProjectTile } from '../../../src/components/ProjectTile';
import { PROJECTS } from './data';

type Theme = 'dark' | 'light';

const VARIANTS: { id: Variant; label: string }[] = [
  { id: 'today', label: 'Today' },
  { id: '1', label: '1 Above the view' },
  { id: '2', label: '2 Chats view' },
  { id: '3', label: '3 Inside the work' },
  { id: '4', label: '4 Over its work' },
];
const VIEWS: { id: View; label: string }[] = [
  { id: 'project', label: 'By project' },
  { id: 'inbox', label: 'Inbox' },
  { id: 'machine', label: 'By machine' },
  { id: 'tag', label: 'By tag' },
  { id: 'chats', label: 'By chat (2)' },
  { id: 'tasks', label: 'Tasks only' },
];

function readParams() {
  const q = new URLSearchParams(location.search);
  return {
    v: (q.get('v') as Variant) || 'today',
    view: (q.get('view') as View) || 'project',
    theme: (q.get('theme') as Theme) || 'dark',
  };
}

function Radios<T extends string>({
  name,
  legend,
  options,
  value,
  onChange,
}: {
  name: string;
  legend: string;
  options: { id: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <fieldset>
      <legend>{legend}</legend>
      {options.map((o) => (
        <label key={o.id}>
          <input type="radio" name={name} checked={value === o.id} onChange={() => onChange(o.id)} />
          {o.label}
        </label>
      ))}
    </fieldset>
  );
}

const LINES = [
  ['dim', '› npm run test:full'],
  ['', ''],
  ['', ' ✓ src/__tests__/integration/ouid/server.test.ts (14)'],
  ['', ' ✓ src/__tests__/integration/ouid/reconnect.test.ts (9)'],
  ['', ''],
  ['', '⏺ The daemon keeps sessions alive across restarts.'],
];

function MainArea() {
  return (
    <div className="flex-1 min-w-0 flex flex-col">
      <div className="h-[72px] shrink-0 flex items-center gap-3 px-4">
        <span className="[&>*]:!w-8 [&>*]:!h-8 [&>*]:!rounded-lg [&>*]:!text-[13px]">
          <ProjectTile project={PROJECTS[0]} />
        </span>
        <div className="flex flex-col min-w-0">
          <span className="text-[14px] font-semibold">ouid: background server for persistent sessions</span>
          <span className="text-[12px] text-text-secondary">ouijit · T-660</span>
        </div>
      </div>
      <div className="flex-1 min-h-0 px-4 pb-4 flex">
        <div className="flex-1 rounded-[14px] glass-bevel relative border border-bezel-panel overflow-hidden bg-terminal-bg p-4 font-mono text-[12.5px] leading-[20px] text-terminal-fg">
          {LINES.map(([tone, line], i) => (
            <div key={i} style={{ color: tone === 'dim' ? 'var(--color-text-tertiary)' : undefined }}>
              {line || '\u00a0'}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function App() {
  const [state, setState] = useState(readParams);
  useEffect(() => {
    if (state.theme === 'light') document.documentElement.dataset.theme = 'light';
    else delete document.documentElement.dataset.theme;
    history.replaceState(null, '', `?${new URLSearchParams(state)}`);
  }, [state]);
  const set = (patch: Partial<typeof state>) => setState((s) => ({ ...s, ...patch }));
  return (
    <>
      <div className="mock-toolbar">
        <strong style={{ color: '#888', fontWeight: 500 }}>Mock</strong>
        <Radios name="v" legend="Chats" options={VARIANTS} value={state.v} onChange={(v) => set({ v })} />
        <Radios name="view" legend="View" options={VIEWS} value={state.view} onChange={(view) => set({ view })} />
        <Radios
          name="theme"
          legend="Theme"
          options={[
            { id: 'dark' as Theme, label: 'Dark' },
            { id: 'light' as Theme, label: 'Light' },
          ]}
          value={state.theme}
          onChange={(theme) => set({ theme })}
        />
      </div>
      <div className="mock-stage">
        <div className="app-window" style={{ width: 1200, height: 860 }}>
          <div className="app-window-lights" aria-hidden="true">
            <span style={{ background: '#ff5c60' }} />
            <span style={{ background: '#fac800' }} />
            <span style={{ background: '#35c759' }} />
          </div>
          <div className="flex h-full min-h-0">
            <Sidebar key={state.v} variant={state.v} view={state.view} setView={(view) => set({ view })} />
            <div className="pane-seam relative z-[1] w-px shrink-0 -ml-px" />
            <MainArea />
          </div>
        </div>
      </div>
    </>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
