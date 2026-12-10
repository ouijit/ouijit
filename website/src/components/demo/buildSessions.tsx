import { ChatView } from '../../ouijit-ui/components/chat/ChatView';
import type { ChatFixtureNode, ChatStep } from '../../ouijit-ui/components/chat/types';

const command = (title: string, status?: ChatStep['status']): ChatStep => ({ tool: 'command', title, status });
const edit = (path: string, added: number, removed = 0): ChatStep => ({ tool: 'edit', title: path, added, removed });
const read = (path: string): ChatStep => ({ tool: 'read', title: path });
const search = (title: string): ChatStep => ({ tool: 'search', title });

function session(task: number, label: string, branch: string, nodes: ChatFixtureNode[], used: number) {
  return {
    task: `T-${task}`,
    label,
    branch,
    body: <ChatView nodes={nodes} composer={{ usage: { used, window: 200_000 }, busy: true }} />,
  };
}

/** Each chat ends mid-turn: every task on the board is still running. */
export const SESSIONS = [
  session(
    16,
    'Bump Vite to 6.3',
    'bump-vite-6-3',
    [
      { kind: 'user', id: 'u1', text: 'Bump Vite to 6.3 and fix whatever the upgrade breaks.' },
      { kind: 'work', id: 'w1', ms: 48_000, steps: [read('package.json'), command('npm install vite@6.3'), command('npm run build', 'failed')] },
      {
        kind: 'said',
        id: 'a1',
        text: 'The build fails on `import.meta.glob` with `as: "raw"`, which 6.3 removed. Two call sites, both in `src/trails/`. Switching them to `query: "?raw"`.',
      },
      { kind: 'work', id: 'w2', ms: 21_000, open: true, steps: [edit('src/trails/fixtures.ts', 2, 2), edit('src/trails/icons.ts', 1, 1), command('npm run build')] },
      { kind: 'working', id: 'doing', phrase: 'Thinking', ms: 134_000 },
    ],
    31_000,
  ),
  session(
    17,
    'Add a report-a-closure link',
    'report-a-closure-link',
    [
      { kind: 'user', id: 'u1', text: 'Add a report-a-closure link to trail pages. It opens an email to the trail’s ranger district.' },
      {
        kind: 'work',
        id: 'w1',
        ms: 63_000,
        steps: [search('rangerDistrict'), read('src/trails/TrailPage.tsx'), read('src/data/districts.json'), edit('src/trails/ClosureLink.tsx', 41), edit('src/trails/TrailPage.tsx', 3)],
      },
      {
        kind: 'said',
        id: 'a1',
        text: '41 of the 46 districts in `districts.json` have an email. The other five get their phone number instead. Writing the test next.',
      },
      { kind: 'working', id: 'doing', phrase: 'Thinking', ms: 97_000 },
    ],
    44_000,
  ),
  session(
    18,
    'Pins vanish after switching map style',
    'pins-vanish-after-switching',
    [
      {
        kind: 'user',
        id: 'u1',
        text: 'Pins vanish after switching map style (#212). Switch to satellite and the trailhead pins are gone until a reload.',
      },
      { kind: 'work', id: 'w1', ms: 37_000, steps: [read('src/map/TrailMap.tsx'), search('setStyle'), read('src/map/pins.ts')] },
      {
        kind: 'said',
        id: 'a1',
        text: '`map.setStyle()` drops every layer the new style doesn’t define, the pins included. Re-adding them on `style.load`.',
      },
      { kind: 'work', id: 'w2', ms: 26_000, open: true, steps: [edit('src/map/pins.ts', 9, 2), command('npm test -- pins')] },
      { kind: 'working', id: 'doing', phrase: 'Thinking', ms: 71_000 },
    ],
    38_000,
  ),
  session(
    19,
    'Show sunset time on trail pages',
    'show-sunset-time-on',
    [
      { kind: 'user', id: 'u1', text: 'Show sunset time on trail pages, next to the trailhead, so a late start knows how much light is left.' },
      { kind: 'work', id: 'w1', ms: 29_000, open: true, steps: [search('suncalc'), read('src/trails/TrailHeader.tsx'), command('npm install suncalc')] },
      { kind: 'working', id: 'doing', phrase: 'Thinking', ms: 42_000 },
    ],
    19_000,
  ),
];

export const N = SESSIONS.length;

/** The stack's own geometry: what a back card peeks above the one in front,
 *  and how much it narrows. The app caps its depth ramp at four cards, so a
 *  deeper stack supplies its own rather than repeating the fourth. */
export const PEEK = 24;
/** Clearance above the deepest card. A shade over the desk's 36px padding,
 *  since the back cards narrow and read lighter than the front one. */
export const TOP_PAD = 44;
export const NARROW = 0.014;
