import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './mock.css';
import { DirectionA, DirectionB, DirectionC, DirectionD, type View } from './directions';
import { Icon, ProjectTile } from './parts';
import { PROJECTS } from './data';

type Direction = 'A' | 'B' | 'C' | 'D';
type Theme = 'dark' | 'light';

const DIRECTIONS: { id: Direction; label: string }[] = [
  { id: 'A', label: 'A · Refined tree' },
  { id: 'B', label: 'B · Inbox first' },
  { id: 'C', label: 'C · Project rail' },
  { id: 'D', label: 'D · Status lanes' },
];
const VIEWS: { id: View; label: string }[] = [
  { id: 'project', label: 'By project' },
  { id: 'inbox', label: 'Inbox' },
  { id: 'machine', label: 'By machine' },
  { id: 'tasks', label: 'Tasks only' },
  { id: 'status', label: 'By status' },
];

function readParams() {
  const q = new URLSearchParams(location.search);
  return {
    d: (q.get('d') as Direction) || 'A',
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

const TERMINAL_LINES = [
  ['dim', '› npm run test:full'],
  ['', ''],
  ['', ' ✓ src/__tests__/integration/ouid/server.test.ts (14)'],
  ['', ' ✓ src/__tests__/integration/ouid/reconnect.test.ts (9)'],
  ['', ' ✓ src/__tests__/renderer/sidebar.test.tsx (22)'],
  ['dim', ''],
  ['', '⏺ The daemon keeps sessions alive across restarts. Next it'],
  ['', '  needs to run the full suite, including e2e.'],
  ['', ''],
  ['warn', '  Run npm run test:full?  [y] yes  [n] no  [a] always'],
];

function MainArea() {
  const ouijit = PROJECTS[0];
  return (
    <div className="flex-1 min-w-0 flex flex-col" style={{ opacity: 0.4, filter: 'saturate(0.7)' }}>
      <div className="h-[72px] shrink-0 flex items-center gap-3 px-4">
        <ProjectTile project={ouijit} size={32} />
        <div className="flex flex-col min-w-0">
          <span className="text-[14px] font-semibold">ouid: background server for persistent sessions</span>
          <span className="text-[12px] text-text-secondary">ouijit · T-660</span>
        </div>
        <span className="flex-1" />
        <span className="h-9 w-9 rounded-[14px] glass-bevel relative border border-bezel bg-background-secondary flex items-center justify-center text-text-secondary">
          <Icon name="plus" className="w-5 h-5" />
        </span>
      </div>
      <div className="flex-1 min-h-0 px-4 pb-4 flex gap-3">
        <div className="flex-1 rounded-[14px] glass-bevel relative border border-bezel-panel overflow-hidden bg-terminal-bg flex flex-col">
          <div className="h-9 shrink-0 flex items-center gap-2 px-3 bg-terminal-surface text-[12px] text-text-secondary">
            <span className="w-1.5 h-1.5 rounded-full bg-claude" />
            claude
          </div>
          <div className="p-4 font-mono text-[12.5px] leading-[20px] text-terminal-fg">
            {TERMINAL_LINES.map(([tone, line], i) => (
              <div
                key={i}
                style={{ color: tone === 'dim' ? 'var(--color-text-tertiary)' : tone === 'warn' ? 'var(--color-claude)' : undefined }}
              >
                {line || '\u00a0'}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function App() {
  const [state, setState] = useState(readParams);
  useEffect(() => {
    document.documentElement.dataset.theme = state.theme === 'light' ? 'light' : '';
    if (state.theme !== 'light') delete document.documentElement.dataset.theme;
    const q = new URLSearchParams({ d: state.d, view: state.view, theme: state.theme });
    history.replaceState(null, '', `?${q}`);
  }, [state]);
  const set = (patch: Partial<typeof state>) => setState((s) => ({ ...s, ...patch }));
  const props = { view: state.view, setView: (view: View) => set({ view }) };
  return (
    <>
      <div className="mock-toolbar">
        <strong style={{ color: '#888', fontWeight: 500 }}>Mock</strong>
        <Radios name="d" legend="Direction" options={DIRECTIONS} value={state.d} onChange={(d) => set({ d })} />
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
        <div className="app-window" style={{ width: 1440, height: 900 }}>
          <div className="app-window-lights" aria-hidden="true">
            <span style={{ background: '#ff5c60' }} />
            <span style={{ background: '#fac800' }} />
            <span style={{ background: '#35c759' }} />
          </div>
          <div className="flex h-full min-h-0">
            {state.d === 'A' && <DirectionA {...props} />}
            {state.d === 'B' && <DirectionB {...props} />}
            {state.d === 'C' && <DirectionC {...props} />}
            {state.d === 'D' && <DirectionD {...props} />}
            <div className="pane-seam relative z-[1] w-px shrink-0 -ml-px" />
            <MainArea />
          </div>
        </div>
      </div>
    </>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
