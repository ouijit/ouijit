import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { createRoot } from 'react-dom/client';
import './mock.css';
import { ContentArrows, Sidebar, VIEWS, type View } from './sidebar';
import { CHATS, MACHINES, ROWS, SELECTED, STATES, STATE_LABELS } from './data';
import { SCENE, SCENES } from './scenes';

// URL params: ?view=projects|inbox|machines|tags|tasks|chats
//   &menu=view opens the view dropdown
//   &machines=none and &tags=none show the empty states; &theme=light
//   &states=1 shows every row state, labeled beside the sidebar
//   ?scene=<id> stages one moment from plans/sidebar-spec.md (scenes.ts); the scene list is bottom right
function readParams() {
  const q = new URLSearchParams(location.search);
  const view = q.get('view') as View;
  return {
    view: VIEWS.some((v) => v.id === view) ? view : ((SCENE?.view ?? 'projects') as View),
    menu: q.get('menu') ?? (SCENE?.pickerOpen || SCENE?.pickerFocus ? 'view' : null),
    noMachines: q.get('machines') === 'none' || !!SCENE?.noMachines,
    noTags: q.get('tags') === 'none',
    theme: q.get('theme') === 'light' ? 'light' : 'dark',
  };
}

function MainArea() {
  return (
    <div className="flex-1 min-w-0 flex flex-col">
      {/* The content's title bar (TitleBarReact): Back and Forward before the title. */}
      <div className="h-[72px] shrink-0 flex items-center gap-2 pl-4 pr-4">
        <ContentArrows />
        <span className="ml-1.5 flex-1 min-w-0 truncate text-[14px] font-semibold">
          {[...CHATS, ...ROWS, ...ROWS.flatMap((r) => r.sessions ?? [])].find((x) => x.id === SELECTED)?.title ?? ''}
        </span>
      </div>
      <div className="flex-1 min-h-0 px-4 pb-4 flex">
        <div className="flex-1 rounded-[14px] glass-bevel border border-bezel-panel bg-terminal-bg" />
      </div>
    </div>
  );
}

/** Mock chrome for ?states=1: each row's state in plain gray, level with the row, right of the sidebar. */
function StateLabels() {
  const ref = useRef<HTMLDivElement>(null);
  const [labels, setLabels] = useState<{ key: string; top: number; text: string }[]>([]);
  useLayoutEffect(() => {
    const measure = () => {
      const base = ref.current?.getBoundingClientRect();
      if (!base) return;
      const next = Object.entries(STATE_LABELS).flatMap(([key, text]) => {
        const [kind, id] = key.split(':');
        const el = document.querySelector(`[data-${kind}="${CSS.escape(id)}"]`);
        if (!el) return [];
        const r = el.getBoundingClientRect();
        return [{ key, text, top: r.top - base.top + r.height / 2 }];
      });
      setLabels((was) => (JSON.stringify(was) === JSON.stringify(next) ? was : next));
    };
    measure();
    const t = setInterval(measure, 250);
    return () => clearInterval(t);
  }, []);
  return (
    <div ref={ref} className="absolute inset-y-0 left-[276px] w-80 pointer-events-none z-[2]">
      {labels.map((l) => (
        <span
          key={l.key}
          className="absolute left-0 -translate-y-1/2 text-[12px] whitespace-nowrap"
          style={{ top: l.top, color: '#8e8e93', font: '12px -apple-system, BlinkMacSystemFont, sans-serif' }}
        >
          ← {l.text}
        </span>
      ))}
    </div>
  );
}

/** Mock chrome: the scene's title and note, bottom left of the main area. */
function SceneCaption() {
  return (
    <div
      className="absolute left-[292px] bottom-8 w-[420px] z-[2] pointer-events-none"
      style={{ font: '13px -apple-system, BlinkMacSystemFont, sans-serif', color: '#8e8e93' }}
    >
      <div style={{ fontWeight: 600 }}>{SCENE!.title}</div>
      <div>{SCENE!.note}</div>
    </div>
  );
}

/** Mock chrome, outside the app window: every scene, grouped, and the theme. */
function SceneList({ theme }: { theme: string }) {
  const href = (id: string | null, t = theme) => {
    const q = new URLSearchParams();
    if (id) q.set('scene', id);
    if (t === 'light') q.set('theme', 'light');
    return `?${q}`;
  };
  const groups = [...new Set(SCENES.map((s) => s.group))];
  const link = (active: boolean): CSSProperties => ({
    display: 'block',
    padding: '2px 6px',
    borderRadius: 5,
    color: active ? '#fff' : '#333',
    background: active ? '#222' : 'transparent',
    textDecoration: 'none',
  });
  return (
    <nav
      aria-label="Scenes"
      style={{
        position: 'fixed',
        right: 12,
        bottom: 12,
        top: 12,
        width: 220,
        overflowY: 'auto',
        zIndex: 20000,
        padding: 10,
        borderRadius: 10,
        background: '#f6f6f7',
        border: '1px solid #c8c8cc',
        font: '12px -apple-system, BlinkMacSystemFont, sans-serif',
      }}
    >
      <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
        <a href={href(SCENE?.id ?? null, 'dark')} style={link(theme !== 'light')}>
          Dark
        </a>
        <a href={href(SCENE?.id ?? null, 'light')} style={link(theme === 'light')}>
          Light
        </a>
        <a href={href(null)} style={{ ...link(!SCENE), marginLeft: 'auto' }}>
          Free play
        </a>
      </div>
      {groups.map((g) => (
        <div key={g} style={{ marginBottom: 8 }}>
          <div style={{ color: '#888', margin: '4px 6px' }}>{g}</div>
          {SCENES.filter((s) => s.group === g).map((s) => (
            <a key={s.id} href={href(s.id)} data-scene={s.id} style={link(SCENE?.id === s.id)}>
              {s.title}
            </a>
          ))}
        </div>
      ))}
    </nav>
  );
}

function App() {
  const [state, setState] = useState(readParams);
  useEffect(() => {
    if (state.theme === 'light') document.documentElement.dataset.theme = 'light';
    else delete document.documentElement.dataset.theme;
    const q = new URLSearchParams({ view: state.view });
    if (SCENE) q.set('scene', SCENE.id);
    if (state.noMachines) q.set('machines', 'none');
    if (state.noTags) q.set('tags', 'none');
    if (STATES && !SCENE?.states) q.set('states', '1');
    if (state.theme === 'light') q.set('theme', 'light');
    history.replaceState(null, '', `?${q}`);
  }, [state]);
  return (
    <div className="mock-stage">
      <div className="app-window" style={{ width: 1100, height: 940 }}>
        <div className="app-window-lights" aria-hidden="true">
          <span style={{ background: '#ff5c60' }} />
          <span style={{ background: '#fac800' }} />
          <span style={{ background: '#35c759' }} />
        </div>
        <div className="relative flex h-full min-h-0">
          <Sidebar
            view={state.view}
            setView={(view) => setState((s) => ({ ...s, view }))}
            world={{ machines: state.noMachines ? [] : MACHINES, tagged: !state.noTags }}
            menu={state.menu}
            setMenu={(menu) => setState((s) => ({ ...s, menu }))}
          />
          <div className="pane-seam relative z-[1] w-px shrink-0 -ml-px" />
          <MainArea />
          {STATES && <StateLabels />}
          {SCENE && <SceneCaption />}
        </div>
      </div>
      <SceneList theme={state.theme} />
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
