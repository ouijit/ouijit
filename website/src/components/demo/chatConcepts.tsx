import type { ReactNode } from 'react';
import type { ChatFixtureNode, ChatStep } from '../../ouijit-ui/components/chat/types';
import type { TaskWithWorkspace } from '../../ouijit-ui/types';
import type { PlanFixture, PreviewFixture } from './MockPanels';
import { HORIZON, type DemoProject, type SidebarSession } from './MockSidebar';
import { chatBaseSessions, chatBaseTasks } from './featuresFixtures';
import iosevka from '../../../../src/assets/fonts/iosevka-extended-regular.woff2?url';
import invoicesPage from './invoicesPage.html?raw';
import trailheadPageB from './trailheadPageB.html?raw';
import trailheadPageSaguaro from './trailheadPageSaguaro.html?raw';
import stencil from '../../assets/demo-fonts/big-shoulders-stencil-display-wght.woff2?url';
import overpass from '../../assets/demo-fonts/overpass-wght.woff2?url';
import rammetto from '../../assets/demo-fonts/rammetto-one.woff2?url';
import chivo from '../../assets/demo-fonts/chivo-wght.woff2?url';
import chivoMono from '../../assets/demo-fonts/chivo-mono-wght.woff2?url';
import tempoPage from './tempoPage.html?raw';
import tempoPageB from './tempoPageB.html?raw';
import almanacPage from './almanacPage.html?raw';
import ouijitChangelogPage from './ouijitChangelogPage.html?raw';
import ouijitDocsPage from './ouijitDocsPage.html?raw';

type Slot = 0 | 1 | 2;
type Twelve = [string, string, string, string, string, string, string, string, string, string, string, string];

interface ConceptSource {
  label: string;
  project: DemoProject;
  chatTitle: string;
  otherChats: [string, string];
  /** Tasks 1 to 12, oldest first: 1-4 running in terminals, 5-7 to do, 8-9 in review, 10-12 done. */
  backlog?: Twelve;
  tasks: [string, string, string];
  /** The task that has finished and sits in review. */
  done: Slot;
  /** The task whose chat, ask and browser panel the task scene shows. */
  focus: Slot;
  homePrompt: string;
  started: string;
  finished: string;
  taskNodes: ChatFixtureNode[];
  ask: string;
  plan: PlanFixture;
  preview: { url: string; title: string; html: string };
}

export interface ChatConcept {
  id: string;
  label: string;
  project: DemoProject;
  projectPath: string;
  chatTitle: string;
  chats: { id: string; title: string }[];
  tasks: TaskWithWorkspace[];
  sessions: Record<number, SidebarSession[]>;
  names: [string, string, string];
  numbers: [number, number, number];
  done: Slot;
  focus: Slot;
  homeNodes: ChatFixtureNode[];
  taskNodes: ChatFixtureNode[];
  ask: string;
  plan: PlanFixture;
  preview: PreviewFixture;
  previewBefore: PreviewFixture;
  html: string;
}

const SCROLL_TO_FEATURE = `addEventListener('load', () => setTimeout(() => {
  const target = document.querySelector('#profile')?.closest('.card');
  if (target) scrollTo({ top: target.offsetTop - 12, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}, 700));`;

const FIRST_TASK = 13;
const STATUS_BY_POSITION: TaskWithWorkspace['status'][] = [
  'in_progress', 'in_progress', 'in_progress', 'in_progress',
  'todo', 'todo', 'todo',
  'in_review', 'in_review',
  'done', 'done', 'done',
];

const slug = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .split('-')
    .slice(0, 4)
    .join('-');

const command = (title: string, status?: ChatStep['status']): ChatStep => ({ tool: 'command', title, status });
const edit = (path: string, added: number, removed = 0): ChatStep => ({ tool: 'edit', title: path, added, removed });
const read = (path: string): ChatStep => ({ tool: 'read', title: path });
const search = (title: string): ChatStep => ({ tool: 'search', title });

function build(id: string, source: ConceptSource): ChatConcept {
  const projectPath = `/Users/you/Code/${source.project.name}`;
  const numbers = [FIRST_TASK, FIRST_TASK + 1, FIRST_TASK + 2] as [number, number, number];
  const task = (taskNumber: number, name: string, status: TaskWithWorkspace['status'], withBranch: boolean) => ({
    taskNumber,
    name,
    status,
    branch: withBranch ? `${slug(name)}-${100 + taskNumber * 2}` : undefined,
    worktreePath: withBranch ? `${projectPath}-worktrees/T-${taskNumber}` : undefined,
    createdAt: '2026-12-08T09:00:00Z',
  });

  const backlog = source.backlog
    ? source.backlog.map((name, i) => task(i + 1, name, STATUS_BY_POSITION[i], STATUS_BY_POSITION[i] !== 'todo'))
    : chatBaseTasks;
  const nameOf = (n: number) => backlog.find((t) => t.taskNumber === n)?.name ?? '';

  const tasks = [
    ...backlog,
    ...source.tasks.map((name, i) => task(numbers[i], name, i === source.done ? 'in_review' : 'in_progress', true)),
  ];

  const sessions: Record<number, SidebarSession[]> = {};
  for (const [n, list] of Object.entries(chatBaseSessions)) {
    sessions[Number(n)] = list.map((s) => ({ ...s, label: nameOf(Number(n)) }));
  }
  source.tasks.forEach((name, i) => {
    const done = i === source.done;
    sessions[numbers[i]] = [
      {
        ptyId: `capture-chat-${numbers[i]}`,
        label: name,
        status: done ? 'ready' : 'thinking',
        chat: true,
        ...(done ? { unread: true } : {}),
      },
    ];
  });

  const homeNodes: ChatFixtureNode[] = [
    { kind: 'user', id: 'u1', text: source.homePrompt },
    {
      kind: 'work',
      id: 'w1',
      ms: 9000,
      steps: [
        ...source.tasks.map((n) => command(`ouijit task create "${n}"`)),
        ...numbers.map((n) => command(`ouijit task start ${n}`)),
      ],
    },
    { kind: 'said', id: 'a1', text: source.started },
    { kind: 'wake', id: 'k1', notes: [{ kind: 'event', text: `${source.tasks[source.done]} finished its turn` }] },
    { kind: 'said', id: 'a2', text: source.finished },
  ];

  const taskNodes: ChatFixtureNode[] = [
    ...source.taskNodes,
    { kind: 'ask', id: 'ask1', command: source.ask, waiting: true },
    { kind: 'working', id: 'doing', phrase: 'Thinking', ms: 300_000 },
  ];

  const html = source.preview.html
    .replaceAll('__IOSEVKA__', iosevka)
    .replaceAll('__STENCIL__', stencil)
    .replaceAll('__OVERPASS__', overpass)
    .replaceAll('__RAMMETTO__', rammetto)
    .replaceAll('__CHIVO__', chivo)
    .replaceAll('__CHIVOMONO__', chivoMono);
  const page = (doc: string) => (
    <iframe title={source.preview.title} srcDoc={doc} className="absolute inset-0 w-full h-full border-0" />
  );
  // The task's chat shows its feature: the page scrolls to the profile it added.
  const preview: PreviewFixture = {
    url: source.preview.url,
    title: source.preview.title,
    page: page(html.replace('</body>', `<script>${SCROLL_TO_FEATURE}</script></body>`)),
  };
  // Before the task lands, the page has no profile.
  const previewBefore: PreviewFixture = {
    ...preview,
    page: page(html.replace('</head>', '<style>.card:has(#profile){display:none}</style></head>')),
  };

  return {
    id,
    label: source.label,
    project: source.project,
    projectPath,
    chatTitle: source.chatTitle,
    chats: [
      { id: 'home-capture', title: source.chatTitle },
      { id: 'home-capture-2', title: source.otherChats[0] },
      { id: 'home-capture-3', title: source.otherChats[1] },
    ],
    tasks,
    sessions,
    names: source.tasks,
    numbers,
    done: source.done,
    focus: source.focus,
    homeNodes,
    taskNodes,
    ask: source.ask,
    plan: source.plan,
    preview,
    previewBefore,
    html,
  };
}

const bold = (names: string[]) => `**${names[0]}**, **${names[1]}** and **${names[2]}**`;
const plan = (filename: string, body: ReactNode): PlanFixture => ({ filename, body });
const Box = ({ done = false }: { done?: boolean }) => <input type="checkbox" checked={done} readOnly />;

/* ─── Invoices (the baseline) ─────────────────────────────────────── */

const INVOICES: [string, string, string] = [
  'Add CSV export to invoices table',
  'Add per-row selection to invoices',
  'Refactor billing webhook router',
];

const invoices = build('invoices', {
  label: 'Invoices (baseline)',
  project: HORIZON,
  chatTitle: 'Invoices work',
  otherChats: ['Release notes for 2.4', 'Why CI is slow on main'],
  tasks: INVOICES,
  done: 0,
  focus: 2,
  homePrompt: 'Split the invoices work into tasks and start them. Keep the CSV export apart from the row selection.',
  started: `Started three tasks, each on its own branch: ${bold(INVOICES)}. I’ll tell you when one needs you.`,
  finished: 'The CSV export is done and in review. Row selection is still running its tests.',
  taskNodes: [
    {
      kind: 'user',
      id: 'u1',
      text: 'Route billing webhooks by event type, and record each delivery so a retry is not handled twice.',
    },
    {
      kind: 'work',
      id: 'w1',
      ms: 101_000,
      said: 1,
      steps: [
        { tool: 'read', title: 'Read the webhook handler' },
        { tool: 'search', title: 'Find where deliveries are logged' },
        { tool: 'edit', title: 'Split the router by event type' },
        { tool: 'edit', title: 'Add the deliveries migration' },
        command('Ask to run the migration'),
      ],
    },
  ],
  ask: 'npm run db:migrate',
  plan: plan(
    'invoices-plan.md',
    <>
      <h1>Invoices work</h1>
      <p>
        Three tasks in <strong>horizon</strong>, each on its own branch so they can be reviewed apart.
      </p>
      <ol>
        <li>
          <strong>{INVOICES[0]}.</strong> An Export CSV button in the toolbar, writing the rows the current filters show.
        </li>
        <li>
          <strong>{INVOICES[1]}.</strong> A checkbox column, and a header checkbox for the page.
        </li>
        <li>
          <strong>{INVOICES[2]}.</strong> Route by event type, and record each delivery so a retry is skipped.
        </li>
      </ol>
      <h2>Why apart</h2>
      <p>
        Export and selection both change <code>InvoicesTable.tsx</code>, but neither needs the other. Kept apart, export
        can ship while selection gets another pass, and whichever lands second rebases.
      </p>
      <h2>What needs you</h2>
      <ul>
        <li>Review each task as it moves to In Review.</li>
        <li>
          The webhook router needs <code>npm run db:migrate</code> before its tests pass. It will ask.
        </li>
      </ul>
    </>,
  ),
  preview: { url: 'http://localhost:5173/invoices', title: 'Invoices · horizon', html: invoicesPage },
});

/* ─── A. trailhead ────────────────────────────────────────────────── */

const TRAIL: [string, string, string] = [
  'Add elevation profiles',
  'Fix map tiles flickering when zooming',
  'Cache trail maps for offline use',
];

const TRAILHEAD_SOURCE: ConceptSource = {
  label: 'A · trailhead',
  project: { name: 'trailhead', initials: 'TR', color: '#3f7d4e' },
  chatTitle: 'Elevation, tile flicker, offline maps',
  otherChats: ['Why is the nearby query slow', 'MapLibre 5 upgrade notes'],
  backlog: [
    'Refactor trail search into its own route',
    'Add photo uploads to trip reports',
    'Audit map colours for colour blindness',
    'Fix GPX import dropping the last point',
    'Bump MapLibre to 5.2',
    'Add a report-a-closure link',
    'Fix units toggle resetting on reload',
    'Speed up the nearby trails query',
    'Rewrite the summer heat warnings',
    'Fix ratings rounding 4.75 down',
    'Add CSV export to trip logs',
    'Bump Node to 22',
  ],
  tasks: TRAIL,
  done: 1,
  focus: 0,
  homePrompt:
    'Three things today: an elevation profile under the map on trail pages, with a marker that follows the cursor. Tiles flicker every time you zoom the trail map. And cache trail maps so a saved trail still works with no signal.',
  started: `Started all three, each on its own branch: ${bold(TRAIL)}. The flicker fix and offline caching both touch \`src/map/TrailMap.tsx\`; whichever lands second rebases. I’ll tell you when one needs you.`,
  finished:
    'The flicker fix is in review as `a91c3e0`. `<TileLayer key={zoom}>` remounted the layer on every zoom step, so each step refetched 38 tiles and blanked the map for ~180 ms. It keeps one layer now: 6 requests a step, no blank frame. Offline caching is still on its service worker. Opened the trail page so you can try it.',
  taskNodes: [
    {
      kind: 'user',
      id: 'u1',
      text: 'Add an elevation profile under the map on trail pages. Hovering it should move a marker along the route on the map. Elevations come from the trail’s GPX.',
    },
    {
      kind: 'work',
      id: 'w1',
      ms: 212_000,
      steps: [
        read('src/trails/TrailPage.tsx'),
        search('parseGpx'),
        read('src/lib/gpx.ts'),
        edit('src/trails/ElevationProfile.tsx', 168),
        edit('src/trails/useTrailCursor.ts', 31),
        edit('src/map/TrailMap.tsx', 12, 4),
        edit('src/trails/TrailPage.tsx', 9, 2),
        edit('src/lib/gpx.ts', 22, 32),
        edit('src/trails/ElevationProfile.test.tsx', 74),
        command('npm test -- trails', 'failed'),
      ],
    },
    {
      kind: 'said',
      id: 'a0',
      text: '45 passed, 1 failed: `ElevationProfile.test.tsx` expected 4.9 mi to the summit and got 7.9. `haversine()` returns kilometres.',
    },
    {
      kind: 'work',
      id: 'w2',
      ms: 38_000,
      open: true,
      steps: [edit('src/lib/gpx.ts', 2, 0), command('npm test -- trails'), command('git commit -m "Add elevation profile"')],
    },
    {
      kind: 'said',
      id: 'a1',
      text: '46 passed. Committed `4e1b9c2`: 6 files, +214 −38. Three of the 12 fixture trails have no elevation in their GPX, so their profile is empty. `tiles:fetch` fills them from the DEM tiles, which needs the network.',
    },
  ],
  ask: 'npm run tiles:fetch -- --dem',
  plan: plan(
    'today.md',
    <>
      <h1>Thursday</h1>
      <p>Three tasks, three branches off main. Only overlap: T-14 and T-15 both edit <code>src/map/TrailMap.tsx</code>.</p>
      <h2>Elevation profile (T-13)</h2>
      <p>
        Under the map in <code>src/trails/TrailPage.tsx</code>. <code>parseGpx()</code> in <code>src/lib/gpx.ts</code>{' '}
        already returns <code>{'{ lat, lon, ele? }[]'}</code>; <code>ele</code> is missing on tracks imported before 2024.
      </p>
      <ul>
        <li>
          <Box done /> Count trails without <code>ele</code>: 214 of 3,902
        </li>
        <li>
          <Box /> <code>ElevationProfile.tsx</code>, plain SVG, same width as the map
        </li>
        <li>
          <Box /> Hover shares distance-along-route with <code>TrailMap</code> through <code>useTrailCursor()</code>
        </li>
        <li>
          <Box /> Fill the 214 from DEM tiles
        </li>
      </ul>
      <pre>
        <code>{`const miles = points.map((_, i) =>
  points.slice(1, i + 1).reduce((d, p, j) => d + haversine(points[j], p), 0));
// smooth ele over 5 points; raw GPS adds ~300 ft of false gain`}</code>
      </pre>
      <h2>Tile flicker (T-14)</h2>
      <p>
        Repro: trail page, trackpad pinch. Suspect <code>key={'{zoom}'}</code> on <code>{'<TileLayer>'}</code>.
      </p>
      <h2>Offline (T-15)</h2>
      <p>Workbox, z10 to z15 inside the trail’s bbox. About 9 MB a trail.</p>
      <h2>Open</h2>
      <ul>
        <li>Profile gain is smoothed, the trail card’s isn’t. They’ll differ by ~5%. Change the card too?</li>
      </ul>
    </>,
  ),
  preview: { url: 'http://localhost:5173/trails/wasson-peak', title: 'Wasson Peak Trail · trailhead', html: trailheadPageSaguaro },
};
const trailhead = build('trailhead', TRAILHEAD_SOURCE);
const trailheadB = build('trailhead-b', {
  ...TRAILHEAD_SOURCE,
  label: 'A · trailhead (blaze page)',
  preview: { ...TRAILHEAD_SOURCE.preview, html: trailheadPageB },
});
const trailheadSaguaro = build('trailhead-saguaro', {
  ...TRAILHEAD_SOURCE,
  label: 'A · trailhead (saguaro page)',
  preview: { url: 'http://localhost:5173/trails/wasson-peak', title: 'Wasson Peak Trail · trailhead', html: trailheadPageSaguaro },
});

/* ─── B. tempo ────────────────────────────────────────────────────── */

const TEMPO: [string, string, string] = [
  'Add swing to the sequencer',
  'Fix playback drifting out of time in Safari',
  'Export a pattern to WAV',
];

const TEMPO_SOURCE: ConceptSource = {
  label: 'B · tempo (light)',
  project: { name: 'tempo', initials: 'TE', color: '#ff6a4d' },
  chatTitle: 'Swing, Safari drift, WAV export',
  otherChats: ['Sample licensing for the 808 kit', 'Why the bundle is 2 MB'],
  backlog: [
    'Refactor the scheduler out of App.tsx',
    'Add MIDI clock in',
    'Fix knob jitter on trackpads',
    'Audit share links for private patterns',
    'Bump Vite to 6.1',
    'Add undo to the step grid',
    'Fix clap sample clipping',
    'Rename Kit to Sounds',
    'Speed up sample decoding',
    'Fix pattern names over 24 characters',
    'Add keyboard shortcuts to the grid',
    'Bump React to 19',
  ],
  tasks: TEMPO,
  done: 1,
  focus: 0,
  homePrompt:
    'Three things today: swing on the step sequencer, one control for the whole pattern. Playback drifts out of time in Safari after a minute or so. And export a pattern to WAV.',
  started: `Started all three: ${bold(TEMPO)}. Swing and the Safari fix both change \`src/audio/scheduler.ts\`, so swing will rebase onto the fix. I’ll tell you when one needs you.`,
  finished:
    'The Safari fix is in review as `7d20f4b`. The scheduler stepped with `setTimeout` and added 25 ms per tick, which Safari stretches; at 112 BPM it drifted 40 ms a bar. It now reads `audioContext.currentTime`: 0.3 ms after 200 bars. WAV export is still running its tests.',
  taskNodes: [
    {
      kind: 'user',
      id: 'u1',
      text: 'Add swing to the step sequencer: one control, 50% to 75%, delaying every second 16th. The grid should show the shift.',
    },
    {
      kind: 'work',
      id: 'w1',
      ms: 174_000,
      steps: [
        read('src/audio/scheduler.ts'),
        read('src/sequencer/StepGrid.tsx'),
        edit('src/audio/scheduler.ts', 14, 3),
        edit('src/sequencer/SwingControl.tsx', 61),
        edit('src/sequencer/StepGrid.tsx', 18, 6),
        edit('src/sequencer/Transport.tsx', 7, 2),
        edit('src/pattern/schema.ts', 4, 1),
        edit('src/audio/scheduler.test.ts', 38),
        command('npm test', 'failed'),
      ],
    },
    {
      kind: 'said',
      id: 'a0',
      text: '82 passed, 1 failed: an old saved pattern has no `swing` field, so loading it gave `NaN` step times.',
    },
    {
      kind: 'work',
      id: 'w2',
      ms: 22_000,
      open: true,
      steps: [edit('src/pattern/schema.ts', 1, 1), command('npm test'), command('git commit -m "Add swing"')],
    },
    {
      kind: 'said',
      id: 'a1',
      text: '83 passed. Committed `c3a0e57`: 6 files, +142 −12. At 58%, each off-beat 16th lands 21 ms late at 112 BPM. The timing suite measures that in real browsers, and Safari can’t be driven from in here.',
    },
  ],
  ask: 'npm run test:browsers',
  plan: plan(
    'today.md',
    <>
      <h1>Today</h1>
      <p>
        Branches off main. Overlap: <code>src/audio/scheduler.ts</code> (swing and the Safari fix).
      </p>
      <h2>Swing (T-13)</h2>
      <ul>
        <li>
          <Box done /> Step times come from <code>nextStepTime()</code> in <code>src/audio/scheduler.ts</code>, called
          from the 25 ms lookahead loop
        </li>
        <li>
          <Box /> Delay odd steps by <code>(swing − 0.5) × 2 × stepDur</code>
        </li>
        <li>
          <Box /> Control in <code>src/sequencer/Transport.tsx</code>, stored on the pattern
        </li>
        <li>
          <Box /> Draw odd steps shifted in <code>StepGrid.tsx</code>
        </li>
      </ul>
      <pre>
        <code>{`const t = start + step * dur
  + (step % 2 ? (swing - 0.5) * 2 * dur : 0);`}</code>
      </pre>
      <h2>Safari drift (T-14)</h2>
      <p>
        Repro: 112 BPM, Safari 18, hats ~40 ms behind the click after 1 bar, ~2.4 s after a minute. Chrome holds. Likely{' '}
        <code>setTimeout</code> deltas summed instead of reading <code>currentTime</code>.
      </p>
      <h2>WAV (T-15)</h2>
      <p>
        <code>OfflineAudioContext</code>, two bars, 16-bit 44.1 kHz.
      </p>
      <h2>Open</h2>
      <ul>
        <li>Swing every track, or hats only? The issue says hats; every machine I know does all of them.</li>
      </ul>
    </>,
  ),
  preview: { url: 'http://localhost:5173/p/late-bus', title: 'Late bus · tempo', html: tempoPage },
};

const tempo = build('tempo', TEMPO_SOURCE);
const tempoB = build('tempo-b', {
  ...TEMPO_SOURCE,
  label: 'B2 · tempo (dark)',
  preview: { ...TEMPO_SOURCE.preview, html: tempoPageB },
});


/* ─── C. almanac ──────────────────────────────────────────────────── */

const ALMANAC: [string, string, string] = [
  'Show sunrise and golden hour on the day view',
  'Fix the forecast showing yesterday after midnight',
  'Upgrade to Vite 6',
];

const almanac = build('almanac', {
  label: 'C · almanac',
  project: { name: 'almanac', initials: 'AL', color: '#2c3a78' },
  chatTitle: 'Golden hour, midnight bug, Vite 6',
  otherChats: ['Which forecast API is cheapest', 'Radar tiles over budget'],
  backlog: [
    'Refactor the forecast client',
    'Add moon phase to the week view',
    'Fix radar frames playing out of order',
    'Audit bundle size on the day view',
    'Bump suncalc',
    'Add °F per location',
    'Fix rain chance showing 101%',
    'Rotate the weather API key',
    'Rewrite the empty search copy',
    'Fix chart tooltip on touch',
    'Add hourly UV index',
    'Bump Node to 22',
  ],
  tasks: ALMANAC,
  done: 1,
  focus: 0,
  homePrompt:
    'Three things today: sunrise, sunset and golden hour on the day view. After midnight the forecast keeps showing yesterday until you reload. And upgrade to Vite 6.',
  started: `Started all three: ${bold(ALMANAC)}. The midnight fix changes \`src/lib/day.ts\`, which the day view reads, so golden hour stays out of that file. I’ll tell you when one needs you.`,
  finished:
    'The midnight fix is in review as `e52b8d1`. `today()` was computed once when the module loaded, in the browser’s timezone, so a tab left open past midnight kept yesterday, and Lisbon viewed from New York flipped 5 hours late. It ticks per location now; the new test crosses midnight in 4 timezones. Vite 6 is still on its Sass warnings.',
  taskNodes: [
    {
      kind: 'user',
      id: 'u1',
      text: 'Show sunrise, sunset and golden hour on the day view: the sun’s arc across the sky, and golden hour shaded on the hourly chart.',
    },
    {
      kind: 'work',
      id: 'w1',
      ms: 196_000,
      steps: [
        read('src/views/DayView.tsx'),
        read('src/api/forecast.ts'),
        search('sunrise'),
        edit('src/components/SunArc.tsx', 142),
        edit('src/lib/sun.ts', 36),
        edit('src/components/HourlyChart.tsx', 38, 5),
        edit('src/views/DayView.tsx', 11, 3),
        edit('src/lib/sun.test.ts', 52),
        command('npm test', 'failed'),
      ],
    },
    {
      kind: 'said',
      id: 'a0',
      text: '60 passed, 1 failed: Tromsø on 9 December has no sunrise, and `goldenHours()` returned `Invalid Date`.',
    },
    {
      kind: 'work',
      id: 'w2',
      ms: 31_000,
      open: true,
      steps: [edit('src/lib/sun.ts', 6, 1), command('npm test'), command('git commit -m "Show golden hour"')],
    },
    {
      kind: 'said',
      id: 'a1',
      text: '61 passed. Committed `9f14c07`: 5 files, +279 −9. To check the arc against real days I want a fresh forecast snapshot for Lisbon, Reykjavík and Singapore, which needs the API key.',
    },
  ],
  ask: 'npm run forecast:snapshot -- lisbon reykjavik singapore',
  plan: plan(
    'today.md',
    <>
      <h1>Wednesday</h1>
      <h2>Golden hour (T-13)</h2>
      <p>
        <code>src/views/DayView.tsx</code>. Sunrise and sunset come from <code>forecast.daily[0]</code>, ISO strings in
        the location’s time.
      </p>
      <ul>
        <li>
          <Box done /> The forecast API has no golden hour field. Compute it
        </li>
        <li>
          <Box /> <code>src/components/SunArc.tsx</code>, sunrise to sunset, sun at now
        </li>
        <li>
          <Box /> Shade golden hour on <code>HourlyChart.tsx</code>
        </li>
        <li>
          <Box /> Polar days: Tromsø in December has no sunrise
        </li>
      </ul>
      <pre>
        <code>{`import SunCalc from 'suncalc';
const t = SunCalc.getTimes(date, lat, lon);
// goldenHourEnd (morning), goldenHour (evening): sun at 6°`}</code>
      </pre>
      <h2>After midnight (T-14)</h2>
      <p>
        <code>today()</code> in <code>src/lib/day.ts</code> runs once at import. Should tick, in the location’s zone.
      </p>
      <h2>Vite 6 (T-15)</h2>
      <p>Bump, fix what breaks. Sass is on the legacy API.</p>
      <h2>Open</h2>
      <ul>
        <li>Golden hour in the location’s time or the viewer’s? Everything else on the day view uses the location’s.</li>
      </ul>
    </>,
  ),
  preview: { url: 'http://localhost:5173/lisbon/today', title: 'Lisbon, today · almanac', html: almanacPage },
});

/* ─── D. Ouijit's website ─────────────────────────────────────────── */

const SITE: [string, string, string] = [
  'Show the 1.12 beta on the changelog',
  'Fix Copy page dropping code blocks',
  'Compress the homepage screenshots',
];

const ouijitSite = build('ouijit-site', {
  label: 'D · ouijit-site',
  project: { name: 'ouijit-site', initials: 'OS', color: '#4ea1ff' },
  chatTitle: 'Changelog beta, Copy page, screenshots',
  otherChats: ['llms.txt vs the CLI reference', 'Homepage copy options'],
  backlog: [
    'Refactor the docs sidebar into a collection',
    'Add the sandbox article cover',
    'Fix code blocks overflowing on mobile',
    'Audit llms.txt against the CLI reference',
    'Bump Astro to 7.5',
    'Add an RSS link to the writing index',
    'Fix the menu trapping focus',
    'Rewrite the download page copy',
    'Port the chat UI to ouijit-ui',
    'Fix OG images for writing posts',
    'Add the Conductor comparison page',
    'Bump Tailwind to 4.3',
  ],
  tasks: SITE,
  done: 1,
  focus: 0,
  homePrompt:
    'Three things today: put the 1.12 beta on the changelog, marked as a beta, with the Chat screenshot. Copy page on the CLI docs copies about half the page. And the homepage screenshots are 9 MB, compress them.',
  started: `Started all three: ${bold(SITE)}. The changelog change is in \`website/src/releases.ts\` and \`website/src/pages/changelog.astro\`; nothing else touches them. I’ll tell you when one needs you.`,
  finished:
    'The Copy page fix is in review as `5be19a3`. On `/docs/cli/` it copied 4,112 of 9,870 characters: the walker in `website/src/layouts/Docs.astro` read `innerText` and skipped every `<pre>`. It copies all 9,870 now. Screenshots are still converting.',
  taskNodes: [
    {
      kind: 'user',
      id: 'u1',
      text: 'Put the 1.12 beta on the changelog: newest beta above the releases, marked as a beta, with the Chat screenshot.',
    },
    {
      kind: 'work',
      id: 'w1',
      ms: 143_000,
      steps: [
        read('website/src/releases.ts'),
        read('website/src/pages/changelog.astro'),
        search('prerelease'),
        edit('website/src/releases.ts', 21, 4),
        edit('website/src/pages/changelog.astro', 14, 2),
        edit('website/src/styles/marketing.css', 19),
        edit('website/src/__tests__/releases.test.ts', 46),
        command('npx vitest run website', 'failed'),
      ],
    },
    {
      kind: 'said',
      id: 'a0',
      text: '11 passed, 1 failed: GitHub returns betas as drafts, not prereleases, so `latestBeta()` found none.',
    },
    {
      kind: 'work',
      id: 'w2',
      ms: 26_000,
      open: true,
      steps: [
        edit('website/src/releases.ts', 3, 1),
        command('npx vitest run website'),
        command('git commit -m "Show the latest beta on the changelog"'),
      ],
    },
    {
      kind: 'said',
      id: 'a1',
      text: '12 passed. Committed `d81e6f2`: 4 files, +103 −7. The preview builds from a fixture. Drafts only come back with a token, so a real build needs yours.',
    },
  ],
  ask: 'GITHUB_TOKEN=$(gh auth token) npm run build',
  plan: plan(
    'today.md',
    <>
      <h1>Site, Wednesday</h1>
      <h2>Beta on the changelog (T-13)</h2>
      <p>
        <code>website/src/releases.ts</code> drops <code>draft</code> and <code>prerelease</code>. Betas are published as
        drafts (<code>v1.12.0-beta.32</code> is one), so they never reach{' '}
        <code>website/src/pages/changelog.astro</code>.
      </p>
      <ul>
        <li>
          <Box done /> Confirm the API returns drafts with a token: yes, 32 of them for 1.12
        </li>
        <li>
          <Box /> <code>latestBeta()</code>: newest draft whose tag matches <code>-beta.</code>
        </li>
        <li>
          <Box /> Beta pill next to the version, reuse <code>.release header</code>
        </li>
        <li>
          <Box /> Screenshot: <code>/assets/screenshots/chat.png</code>
        </li>
      </ul>
      <pre>
        <code>{`const beta = releases
  .filter((r) => r.draft && /-beta\\.\\d+$/.test(r.tag_name))
  .sort((a, b) => b.created_at.localeCompare(a.created_at))[0];`}</code>
      </pre>
      <h2>Copy page (T-14)</h2>
      <p>
        <code>website/src/layouts/Docs.astro</code>. <code>/docs/cli/</code> is the worst case.
      </p>
      <h2>Screenshots (T-15)</h2>
      <p>
        <code>website/public/assets/screenshots/</code>, 11 PNGs, 9.0 MB. AVIF with PNG fallback.
      </p>
      <h2>Open</h2>
      <ul>
        <li>Draft notes are written as they go. Show the newest beta’s notes, or everything since 1.11.4?</li>
      </ul>
    </>,
  ),
  preview: { url: 'http://localhost:4321/changelog/', title: 'Changelog · Ouijit', html: ouijitChangelogPage },
});

/* ─── D2. Ouijit, the app ─────────────────────────────────────────── */

const APP: [string, string, string] = [
  'Document asks on the Chat docs page',
  'Fix an old saved ask failing the whole chat',
  'Bump nono to 0.83.0',
];

const ouijitApp = build('ouijit-app', {
  label: 'D2 · ouijit',
  project: { name: 'ouijit', initials: 'OU', color: '#4ea1ff' },
  chatTitle: 'Ask docs, old asks, nono bump',
  otherChats: ['Beta notes for 1.12', 'Why the e2e chat test flakes'],
  backlog: [
    'Refactor the PTY resize path',
    'Add Linear issue search to the palette',
    'Fix diff panel losing scroll on refresh',
    'Audit IPC handlers for unchecked paths',
    'Bump Electron to 39',
    'Add a trash retention setting',
    'Fix Zoom In on Linux',
    'Rewrite the onboarding sandbox copy',
    'Speed up the worktree scan on launch',
    'Fix OSC 8 links with spaces',
    'Add --agent to task start',
    'Bump node-pty',
  ],
  tasks: APP,
  done: 1,
  focus: 0,
  homePrompt:
    'Three things today: the Chat docs never say what an ask is, add a section. A chat with an ask saved before asks had names won’t open at all. And bump nono to 0.83.0.',
  started: `Started all three: ${bold(APP)}. The docs change is \`website/src/pages/docs/chat.astro\` and nothing else. I’ll tell you when one needs you.`,
  finished:
    'The old-ask fix is in review as `e4fd1b1`. `askNodes.ts` threw on an ask with no `name`, and one throw failed the whole transcript: 0 of 212 turns rendered. It falls back to the command now, and all 212 render. The nono bump is waiting on its sandbox tests.',
  taskNodes: [
    {
      kind: 'user',
      id: 'u1',
      text: 'Add an Asks section to the Chat docs page: what an ask is, the ask run command, and what each state on the card means.',
    },
    {
      kind: 'work',
      id: 'w1',
      ms: 118_000,
      steps: [
        read('website/src/pages/docs/chat.astro'),
        read('src/chat/askNodes.ts'),
        search('AskPhase'),
        edit('website/src/pages/docs/chat.astro', 34, 2),
        edit('website/public/llms.txt', 6),
        edit('docs/CLI_REFERENCE.md', 4, 1),
        command('npm run docs:check', 'failed'),
      ],
    },
    {
      kind: 'said',
      id: 'a0',
      text: '`docs:check` failed 1 of 14 checks: the page used `--message`, and the CLI reference only has `-m`.',
    },
    {
      kind: 'work',
      id: 'w2',
      ms: 19_000,
      open: true,
      steps: [
        edit('website/src/pages/docs/chat.astro', 1, 1),
        command('npm run docs:check'),
        command('git commit -m "Document asks in Chat"'),
      ],
    },
    {
      kind: 'said',
      id: 'a1',
      text: '14 of 14 pass. Committed `b6c27d0`: 3 files, +44 −3. The page’s screenshot predates the ask card. `npm run capture` retakes it, and it launches the app, so it has to run outside the sandbox.',
    },
  ],
  ask: 'npm run capture -- --scene chat',
  plan: plan(
    'today.md',
    <>
      <h1>Wednesday</h1>
      <h2>Ask docs (T-13)</h2>
      <p>
        <code>website/src/pages/docs/chat.astro</code> mentions Run and Decline once and nothing else. The states are{' '}
        <code>AskPhase</code> in <code>website/src/ouijit-ui/components/chat/types.ts</code>.
      </p>
      <ul>
        <li>
          <Box done /> List the phases: pending, declined, running, in-tab, ran, failed, stopped
        </li>
        <li>
          <Box /> Section after Following, one table. Merge in-tab into Running
        </li>
        <li>
          <Box /> Same wording in <code>docs/CLI_REFERENCE.md</code> and <code>website/public/llms.txt</code>
        </li>
      </ul>
      <pre>
        <code>{`ouijit ask run --wait -- npm run db:migrate
ouijit ask run -m "Needs the keychain" -- npm run release:sign`}</code>
      </pre>
      <h2>Old asks (T-14)</h2>
      <p>
        <code>src/chat/askNodes.ts</code>. Asks saved before names existed have only <code>command</code>.
      </p>
      <h2>nono (T-15)</h2>
      <p>0.83.0. Run the sandbox integration tests before review.</p>
      <h2>Open</h2>
      <ul>
        <li>Does Stopped need its own row, or is it Failed with a note?</li>
      </ul>
    </>,
  ),
  preview: { url: 'http://localhost:4321/docs/chat/#asks', title: 'Chat · Ouijit Docs', html: ouijitDocsPage },
});

const OUIJIT_HERO: [string, string, string] = [
  'Fix the double spawn when a task is started twice',
  'Fix the flaky worktree cleanup test',
  'Cut cold start time',
];

export const ouijitHero = build('ouijit-hero', {
  label: 'Hero · ouijit',
  project: { name: 'ouijit', initials: 'OU', color: '#4ea1ff' },
  chatTitle: 'Before the beta',
  otherChats: ['Beta notes for 1.12', 'Why the e2e chat test flakes'],
  tasks: OUIJIT_HERO,
  done: 0,
  focus: 0,
  homePrompt: '',
  started: '',
  finished: '',
  taskNodes: [],
  ask: '',
  plan: plan(
    'today.md',
    <>
      <h1>Tuesday</h1>
      <p>Beta goes out Thursday. Three things first, one branch each.</p>
      <h2>Double spawn (T-13)</h2>
      <p>
        <code>ouijit task start 13</code> while the card is mid-drag opens two terminals on one worktree. The board
        checks <code>startingTaskNumbers</code>; the CLI push goes straight to <code>spawnTerminalForInProgress</code>.
      </p>
      <ul>
        <li>
          <Box done /> Repro as a test in <code>taskStartService.test.tsx</code>
        </li>
        <li>
          <Box done /> One terminal per task, whichever path starts it
        </li>
      </ul>
      <h2>Flaky cleanup (T-14)</h2>
      <p>
        <code>recoverTaskWorktree.test.ts</code> fails about 1 in 15 on CI with <code>ENOTEMPTY</code> in{' '}
        <code>afterEach</code>.
      </p>
      <h2>Cold start (T-15)</h2>
      <p>2.4 s to first paint on the M1. Profile before touching anything.</p>
      <pre>
        <code>{`npx electron --cpu-prof .vite/build/main.js`}</code>
      </pre>
      <h2>Open</h2>
      <ul>
        <li>Does the legacy JSON import still need to run on every launch?</li>
      </ul>
    </>,
  ),
  preview: { url: 'http://localhost:4321/docs/chat/', title: 'Chat · Ouijit Docs', html: ouijitDocsPage },
});

export const CHAT_CONCEPTS: ChatConcept[] = [trailhead, trailheadB, trailheadSaguaro, tempo, tempoB, almanac, ouijitSite, ouijitApp, invoices];
export const DEFAULT_CONCEPT = trailhead;
