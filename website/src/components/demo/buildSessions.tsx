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
    'Bump Electron to 46',
    'bump-electron-to-46-16',
    [
      { kind: 'user', id: 'u1', text: 'Bump Electron to 46 and fix whatever the upgrade breaks.' },
      { kind: 'work', id: 'w1', ms: 48_000, steps: [read('package.json'), command('npm install electron@46'), command('npm run package', 'failed')] },
      {
        kind: 'said',
        id: 'a1',
        text: '`node-pty` fails to load: it was built against Electron 45’s ABI. Rebuilding it for 46 in the package step.',
      },
      { kind: 'work', id: 'w2', ms: 21_000, open: true, steps: [edit('forge.config.ts', 2, 1), command('npm run package')] },
      { kind: 'working', id: 'doing', phrase: 'Thinking', ms: 134_000 },
    ],
    31_000,
  ),
  session(
    17,
    'Add a trash retention setting',
    'add-a-trash-retention-setting-17',
    [
      { kind: 'user', id: 'u1', text: 'Add a trash retention setting: 7, 30 or 90 days, defaulting to 30.' },
      {
        kind: 'work',
        id: 'w1',
        ms: 63_000,
        steps: [
          search('TRASH_RETENTION_DAYS'),
          read('src/taskTrash.ts'),
          read('src/components/settings/TrashSettingsSection.tsx'),
          edit('src/taskTrash.ts', 6, 2),
          edit('src/components/settings/TrashSettingsSection.tsx', 24),
        ],
      },
      {
        kind: 'said',
        id: 'a1',
        text: '`TRASH_RETENTION_DAYS` is read in two places: the sweep in `trash.ts` and the line in Settings that says how long the trash keeps things. Both read the setting now. Writing the test next.',
      },
      { kind: 'working', id: 'doing', phrase: 'Thinking', ms: 97_000 },
    ],
    44_000,
  ),
  session(
    18,
    'Zoom In does nothing on Linux',
    'zoom-in-does-nothing-on-linux-18',
    [
      {
        kind: 'user',
        id: 'u1',
        text: 'Zoom In does nothing on Linux (#1184). Ctrl+= and the View menu item both leave the size as it is.',
      },
      { kind: 'work', id: 'w1', ms: 37_000, steps: [read('src/appMenu.ts'), search('Cmd+Plus')] },
      {
        kind: 'said',
        id: 'a1',
        text: 'Linux gets the macOS accelerator, `Cmd+Plus`, which Electron never fires there. It needs `Ctrl+=`.',
      },
      { kind: 'work', id: 'w2', ms: 26_000, open: true, steps: [edit('src/appMenu.ts', 3, 1), command('npx vitest run src/__tests__/appMenu.test.ts')] },
      { kind: 'working', id: 'doing', phrase: 'Thinking', ms: 71_000 },
    ],
    38_000,
  ),
  session(
    19,
    'Copy a chat as Markdown',
    'copy-a-chat-as-markdown-19',
    [
      { kind: 'user', id: 'u1', text: 'Copy a chat as Markdown, from the chat’s menu, so a transcript can go in a pull request.' },
      { kind: 'work', id: 'w1', ms: 29_000, open: true, steps: [search('transcript'), read('src/components/chat/ChatView.tsx'), read('src/components/chat/ChatMarkdown.tsx')] },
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
