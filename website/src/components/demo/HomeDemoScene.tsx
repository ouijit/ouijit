import { useEffect, useRef, useState } from 'react';
import { TerminalCardView } from '../../ouijit-ui/components/terminal/TerminalCardView';
import { TerminalHeaderView, TerminalHeaderName } from '../../ouijit-ui/components/terminal/TerminalHeaderView';
import { ChatView } from '../../ouijit-ui/components/chat/ChatView';
import type { ChatFixtureNode, ChatStep, FollowedFixture, WaitingFixture } from '../../ouijit-ui/components/chat/types';
import type { TaskWithWorkspace } from '../../ouijit-ui/types';
import { MockSidebar, type SidebarSession } from './MockSidebar';
import { MockPreviewPanel, MockTabbedPanel, PlanBody, PreviewBody } from './MockPanels';
import { PAGE_TOP } from './AppWindowScene';
import { AppWindow, TaskTitlebar, WINDOW_HEIGHT, WINDOW_WIDTH } from './ChatScenes';
import { DEFAULT_CONCEPT } from './chatConcepts';

const concept = DEFAULT_CONCEPT;
const MIN_SCALE = 0.62;
/** Room left above and below the window when it is scaled to the viewport's height. */
const HEIGHT_MARGIN = 64;
const HOME = 'home-capture';
const STORY = concept.numbers;
const FOCUS = STORY[concept.focus];
const DONE = STORY[concept.done];

/** The window rests on the planned morning; the story plays these beats from there. */
const BEATS = ['planned', 'finished', 'browsed', 'asked', 'opened'] as const;
type Beat = (typeof BEATS)[number];
const AT: Record<Exclude<Beat, 'planned'>, number> = { finished: 600, browsed: 2700, asked: 5600, opened: 9000 };
const LAST = BEATS.length - 1;
/** Of the window, how much has to be on screen before the story plays. */
const VISIBLE_TO_PLAY = 0.8;
/** Pointer travel inside the window, in px, that counts as the visitor taking over. */
const HOVER_INTENT = 60;

type View = { kind: 'chat'; id: string } | { kind: 'task'; taskNumber: number };
type Phase = 'resting' | 'playing' | 'done';

const command = (title: string, status?: ChatStep['status']): ChatStep => ({ tool: 'command', title, status });
const edit = (path: string, added: number, removed = 0): ChatStep => ({ tool: 'edit', title: path, added, removed });
const read = (path: string): ChatStep => ({ tool: 'read', title: path });
const search = (title: string): ChatStep => ({ tool: 'search', title });
const thinking = (ms: number): ChatFixtureNode => ({ kind: 'working', id: 'doing', phrase: 'Thinking', ms });

const TASK_NODES: Record<number, ChatFixtureNode[]> = {
  [STORY[1]]: [
    { kind: 'user', id: 'u1', text: 'Tiles flicker every time you zoom the trail map. Find out why and fix it.' },
    {
      kind: 'work',
      id: 'w1',
      ms: 96_000,
      steps: [
        read('src/map/TrailMap.tsx'),
        search('TileLayer'),
        edit('src/map/TrailMap.tsx', 3, 5),
        edit('src/map/TrailMap.test.tsx', 28),
        command('npm test -- map'),
        command('git commit -m "Keep one tile layer across zoom steps"'),
      ],
    },
    {
      kind: 'said',
      id: 'a1',
      text: 'Fixed in `a91c3e0`. `<TileLayer key={zoom}>` remounted the layer on every zoom step, so each step refetched 38 tiles and blanked the map for ~180 ms. One layer now: 6 requests a step. 31 passed.',
    },
  ],
  [STORY[2]]: [
    { kind: 'user', id: 'u1', text: 'Cache trail maps so a saved trail still works with no signal.' },
    {
      kind: 'work',
      id: 'w1',
      ms: 141_000,
      steps: [
        read('vite.config.ts'),
        search('saveTrail'),
        read('src/trails/saved.ts'),
        edit('src/sw/tiles.ts', 86),
        edit('vite.config.ts', 14, 1),
      ],
    },
    {
      kind: 'said',
      id: 'a1',
      text: 'Workbox precaches z10 to z15 inside a saved trail’s bbox, about 9 MB a trail. Writing the eviction next, oldest saved trail first.',
    },
    thinking(41_000),
  ],
};

const CHAT_NODES: Record<string, ChatFixtureNode[]> = {
  'home-capture-2': [
    { kind: 'user', id: 'u1', text: 'Why is the nearby trails query slow?' },
    { kind: 'work', id: 'w1', ms: 22_000, steps: [read('src/db/trails.sql'), command('psql -c "explain analyze …"')] },
    {
      kind: 'said',
      id: 'a1',
      text: 'It sorts all 3,902 trails by distance before the `LIMIT 20`: a sequential scan, 410 ms. A GiST index on `trailhead_point` makes it an index scan, 6 ms. It’s task 8 if you want it done.',
    },
  ],
  'home-capture-3': [
    { kind: 'user', id: 'u1', text: 'What breaks if we go to MapLibre 5?' },
    { kind: 'work', id: 'w1', ms: 31_000, steps: [search('maplibre-gl'), read('src/map/TrailMap.tsx'), read('src/map/style.json')] },
    {
      kind: 'said',
      id: 'a1',
      text: 'Two things. `setPaintProperty` on the hillshade layer is renamed, and the style’s `glyphs` URL needs `{fontstack}` quoted. Everything else we call is unchanged.',
    },
  ],
};

function backlogNodes(task: TaskWithWorkspace): ChatFixtureNode[] {
  return [
    { kind: 'user', id: 'u1', text: task.name ?? '' },
    { kind: 'work', id: 'w1', ms: 64_000, steps: [search(task.name?.split(' ').slice(-2).join(' ') ?? ''), read('src/app.tsx')] },
    thinking(18_000),
  ];
}

const reached = (beat: number, name: Beat) => beat >= BEATS.indexOf(name);

/** Fits the window to the frame's width and, so it is whole once scrolled to, to the viewport's height. */
function useFrameScale() {
  const ref = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => {
      const style = getComputedStyle(el);
      const room = el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      const byWidth = Math.min(1, Math.max(MIN_SCALE, room / WINDOW_WIDTH));
      const byHeight = (window.innerHeight - HEIGHT_MARGIN) / WINDOW_HEIGHT;
      setScale(Math.max(0.45, Math.min(byWidth, byHeight)));
    };
    const observer = new ResizeObserver(fit);
    observer.observe(el);
    window.addEventListener('resize', fit);
    fit();
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', fit);
    };
  }, []);
  return { ref, scale };
}

type Answer = null | 'ran' | 'declined';

/**
 * The hero: Chat's page the morning three tasks were split out and started,
 * then, once the window is in view, one finishing, another asking, and that
 * task's own chat with its page open. Anything the visitor does in the window
 * stops the script where it is.
 */
export default function HomeDemoScene() {
  const { ref, scale } = useFrameScale();
  const windowRef = useRef<HTMLDivElement>(null);
  const [beat, setBeat] = useState(0);
  const [phase, setPhase] = useState<Phase>('resting');
  const [reduced, setReduced] = useState(false);
  const [view, setView] = useState<View>({ kind: 'chat', id: HOME });
  const [answer, setAnswer] = useState<Answer>(null);
  const [panelTab, setPanelTab] = useState('plan');
  const [replied, setReplied] = useState(false);
  const timers = useRef<number[]>([]);
  const travel = useRef(0);
  const played = useRef(false);

  const stop = () => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
  };

  const play = () => {
    stop();
    played.current = true;
    travel.current = 0;
    setBeat(0);
    setView({ kind: 'chat', id: HOME });
    setAnswer(null);
    setPanelTab('plan');
    setReplied(false);
    setPhase('playing');
    (['finished', 'browsed', 'asked', 'opened'] as const).forEach((name) => {
      timers.current.push(
        window.setTimeout(() => {
          setBeat(BEATS.indexOf(name));
          if (name === 'browsed') setPanelTab('page');
          if (name === 'opened') {
            setView({ kind: 'task', taskNumber: FOCUS });
            setPhase('done');
          }
        }, AT[name]),
      );
    });
  };

  const interrupt = () => {
    if (phase !== 'playing') return;
    stop();
    setPhase('done');
  };

  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setReduced(true);
      setBeat(BEATS.indexOf('asked'));
      setPanelTab('page');
      return;
    }
    if (window.matchMedia('(max-width: 700px)').matches) return;
    const el = windowRef.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (played.current || entries[0].intersectionRatio < VISIBLE_TO_PLAY) return;
        observer.disconnect();
        play();
      },
      { threshold: [0, 0.25, 0.5, 0.65, VISIBLE_TO_PLAY, 0.9, 1] },
    );
    observer.observe(el);
    return () => {
      observer.disconnect();
      stop();
    };
  }, []);

  useEffect(() => {
    if (!answer) return;
    const timer = window.setTimeout(() => setReplied(true), 1400);
    return () => clearTimeout(timer);
  }, [answer]);

  const go = (next: View) => {
    interrupt();
    setView(next);
  };

  const finished = reached(beat, 'finished');
  const asking = reached(beat, 'asked') && !answer;
  const onAnswer = (_: WaitingFixture, action: string) => {
    interrupt();
    setAnswer(action.startsWith('Decline') ? 'declined' : 'ran');
  };

  const storyStatus = (n: number): TaskWithWorkspace['status'] => (n === DONE && finished ? 'in_review' : 'in_progress');
  const isStory = (n: number) => (STORY as readonly number[]).includes(n);
  const tasks = concept.tasks.map((t) => (isStory(t.taskNumber) ? { ...t, status: storyStatus(t.taskNumber) } : t));

  const ptyOf = (n: number) => concept.sessions[n]?.[0]?.ptyId ?? `capture-chat-${n}`;
  const onScreen = view.kind === 'task' ? [ptyOf(view.taskNumber)] : [];
  const sessions: Record<number, SidebarSession[]> = {};
  for (const [key, list] of Object.entries(concept.sessions)) {
    const n = Number(key);
    if (isStory(n)) {
      const done = n === DONE && finished;
      const seen = view.kind === 'task' && view.taskNumber === n;
      sessions[n] = list.map((s) => ({
        ...s,
        chat: true,
        status: done || (n === FOCUS && asking) ? 'ready' : 'thinking',
        unread: !seen && ((done && view.kind === 'chat') || (n === FOCUS && asking)),
      }));
    } else {
      sessions[n] = list.map((s) => ({ ...s, chat: true }));
    }
  }
  const taskByPty = new Map(Object.entries(sessions).flatMap(([n, list]) => list.map((s) => [s.ptyId, Number(n)])));

  const following: FollowedFixture[] = STORY.map((n, i) => ({
    kind: 'task',
    key: `t${n}`,
    name: concept.names[i],
    project: concept.project.name,
    status: storyStatus(n),
    state: n === DONE && finished ? 'unread' : 'thinking',
    usage: { used: [38_000, 52_000, 47_000][i], window: 200_000 },
  }));

  const [userNode, workNode, startedNode, wakeNode, finishedNode] = concept.homeNodes;
  const homeNodes: ChatFixtureNode[] = [userNode, workNode, startedNode];
  if (finished) homeNodes.push(wakeNode, { ...finishedNode, stream: phase === 'playing' } as ChatFixtureNode);

  const askCard: WaitingFixture[] = asking ? [{ id: 'ask1', asker: concept.names[concept.focus], command: concept.ask }] : [];

  const chats = concept.chats.map((chat) => ({ ...chat, ...(chat.id === HOME && asking ? { waiting: 1 } : {}) }));

  const sidebar = (
    <MockSidebar
      page={null}
      onScreen={onScreen}
      tasks={tasks}
      sessionsByTask={sessions}
      chats={chats}
      project={concept.project}
      selectedChat={view.kind === 'chat' ? view.id : null}
      onChat={(id) => go({ kind: 'chat', id })}
      onTerminal={(ptyId) => {
        const n = taskByPty.get(ptyId);
        if (n !== undefined) go({ kind: 'task', taskNumber: n });
      }}
      onTerminalAlone={(ptyId) => {
        const n = taskByPty.get(ptyId);
        if (n !== undefined) go({ kind: 'task', taskNumber: n });
      }}
      onTask={(n) => go({ kind: 'task', taskNumber: n })}
    />
  );

  let body;
  if (view.kind === 'chat') {
    const title = concept.chats.find((c) => c.id === view.id)?.title ?? '';
    const home = view.id === HOME;
    body = (
      <AppWindow
        scale={scale}
        sidebar={sidebar}
        titlebar={
          <div className="flex items-center ml-1.5 min-w-0 flex-1">
            <span className="text-[15px] font-semibold text-text-primary leading-none tracking-tight truncate">{title}</span>
          </div>
        }
      >
        <div className="relative flex-1 flex flex-row min-h-0 min-w-0 pr-4 pb-4 pt-1">
          <div
            className="relative flex flex-col min-h-0 min-w-0 overflow-hidden grow-0 shrink"
            style={{ flexBasis: home ? '36%' : '100%' }}
          >
            <ChatView
              surface="page"
              nodes={home ? homeNodes : CHAT_NODES[view.id] ?? []}
              following={home ? following : []}
              followingOpen
              waiting={home ? askCard : []}
              onWaitingAnswer={onAnswer}
              composer={{ usage: { used: home ? 24_000 : 12_000, window: 200_000 } }}
            />
          </div>
          {home && (
            <>
              <div className="w-3 shrink-0" />
              <div
                className="relative flex flex-col min-h-0 min-w-0 overflow-hidden grow-0 shrink basis-[64%] glass-bevel rounded-[14px] border border-bezel-panel"
                style={{ background: 'var(--color-terminal-bg)', boxShadow: 'var(--shadow-panel)' }}
              >
                <div className="relative flex-1 min-h-0">
                  <MockTabbedPanel
                    tabs={[
                      { key: 'plan', icon: 'file-text', title: concept.plan.filename, body: <PlanBody fixture={concept.plan} /> },
                      {
                        key: 'page',
                        icon: 'globe-simple',
                        title: concept.preview.title ?? concept.preview.url,
                        body: <PreviewBody fixture={concept.previewBefore} />,
                        pending: !reached(beat, 'browsed'),
                      },
                    ]}
                    active={panelTab}
                    onSelect={setPanelTab}
                  />
                </div>
              </div>
            </>
          )}
        </div>
      </AppWindow>
    );
  } else {
    const n = view.taskNumber;
    const task = concept.tasks.find((t) => t.taskNumber === n);
    const name = task?.name ?? '';
    const focus = n === FOCUS;
    let nodes: ChatFixtureNode[];
    if (focus) {
      const base = concept.taskNodes.filter((node) => node.kind !== 'ask' && node.kind !== 'working');
      if (!reached(beat, 'asked')) nodes = [...base, thinking(4_000)];
      else if (!answer) nodes = concept.taskNodes;
      else {
        nodes = [
          ...base,
          answer === 'ran'
            ? { kind: 'ask', id: 'ask1', command: concept.ask, phase: 'ran', ms: 6_400 }
            : { kind: 'ask', id: 'ask1', command: concept.ask, phase: 'declined' },
          replied
            ? {
                kind: 'said',
                id: 'a2',
                stream: true,
                text:
                  answer === 'ran'
                    ? 'Filled the three from the DEM tiles. All 12 fixture trails draw a profile now; 46 passed.'
                    : 'Left those three empty. Their profile says “No elevation data” instead of drawing a flat line.',
              }
            : thinking(1_200),
        ];
      }
    } else {
      nodes = TASK_NODES[n] ?? (task ? backlogNodes(task) : []);
    }
    const thinkingNow = focus ? !answer || !replied : n !== DONE;
    body = (
      <AppWindow scale={scale} sidebar={sidebar} titlebar={<TaskTitlebar concept={concept} name={name} />}>
        <div className="flex-1 min-w-0 relative">
          <div className="absolute" style={{ left: 16, right: 16, bottom: 16, top: PAGE_TOP }}>
            <TerminalCardView ptyId={ptyOf(n)} isActive backDepth={0}>
              <TerminalHeaderView
                showCloseButton
                status={thinkingNow ? 'thinking' : 'ready'}
                isActive
                nameContent={<TerminalHeaderName label={name} />}
              />
              <div className="relative flex-1 flex flex-row min-h-0 overflow-hidden">
                <div
                  className={`relative flex flex-col min-h-0 min-w-0 overflow-hidden grow-0 shrink ${focus ? 'basis-[42%]' : 'basis-full'}`}
                  style={{ background: 'var(--color-terminal-bg)' }}
                >
                  <ChatView
                    key={n}
                    nodes={nodes}
                    waiting={focus ? askCard : []}
                    onWaitingAnswer={onAnswer}
                    composer={{ usage: { used: 47_000, window: 200_000 }, busy: thinkingNow }}
                  />
                </div>
                {focus && (
                  <>
                    <div className="pane-seam relative w-px shrink-0" />
                    <div
                      className="relative flex flex-col min-h-0 overflow-hidden grow-0 shrink basis-[58%]"
                      style={{ background: 'var(--color-terminal-bg)' }}
                    >
                      <MockPreviewPanel fixture={concept.preview} onClose={() => {}} />
                    </div>
                  </>
                )}
              </div>
            </TerminalCardView>
          </div>
        </div>
      </AppWindow>
    );
  }

  return (
    <div ref={ref} className="app-window-frame">
      <div
        ref={windowRef}
        className="app-window-clip"
        style={{ height: WINDOW_HEIGHT * scale }}
        onPointerDown={interrupt}
        onKeyDown={interrupt}
        onPointerMove={(e) => {
          if (phase !== 'playing') return;
          travel.current += Math.abs(e.movementX) + Math.abs(e.movementY);
          if (travel.current > HOVER_INTENT) interrupt();
        }}
      >
        {body}
      </div>
      <button
        type="button"
        className="cta-docs-link hero-replay"
        data-shown={phase === 'done' && !reduced ? '' : undefined}
        tabIndex={phase === 'done' && !reduced ? 0 : -1}
        onClick={play}
      >
        Replay
      </button>
    </div>
  );
}
