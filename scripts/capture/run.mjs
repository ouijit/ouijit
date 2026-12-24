#!/usr/bin/env node
/**
 * Marketing screenshot driver.
 *
 * Boots the e2e build in capture mode against a temp home, waits for it to be
 * ready, then navigates to each scene and captures it. macOS only.
 *
 * Nothing shows on the screen: the window stays hidden, the app has no Dock
 * icon, and `frame.mjs` puts the window's edge and traffic lights around what
 * the page drew.
 *
 * Env:
 *   OUIJIT_CAPTURE_KEEP=1  leave the temp dir + app running for inspection
 *   OUIJIT_CAPTURE_NATIVE=1  show the window and photograph it with `screencapture`,
 *                            to renew the frame; needs Screen Recording permission
 *   OUIJIT_CAPTURE_SCENES=chat,diff  capture only these scenes, in both themes, and no theme composite
 *   OUIJIT_CAPTURE_OUT_DIR=/tmp/shots  write there instead of the website's screenshots
 *
 * Usage: npm run capture
 */

import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import { createRequire } from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodePng, encodePng, composeDiagonalSlices } from './composite.mjs';
import { frameShot } from './frame.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');
// Write straight into the website's served/committed asset dir so a capture run
// actually updates the images the site (index.astro) and README reference. Astro
// serves `public/` at the site root, so these land at /assets/screenshots/*.png.
const OUT_DIR = process.env.OUIJIT_CAPTURE_OUT_DIR
  ? path.resolve(process.env.OUIJIT_CAPTURE_OUT_DIR)
  : path.join(REPO_ROOT, 'website', 'public', 'assets', 'screenshots');

if (process.platform !== 'darwin') {
  console.error('npm run capture is macOS only.');
  process.exit(1);
}

const KEEP = process.env.OUIJIT_CAPTURE_KEEP === '1';
const NATIVE = process.env.OUIJIT_CAPTURE_NATIVE === '1';

const tempRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-capture-')));
const userDataDir = path.join(tempRoot, 'userData');
const home = path.join(tempRoot, 'home');
const HOME_ENV = {
  HOME: home,
  XDG_CONFIG_HOME: path.join(home, '.config'),
  XDG_DATA_HOME: path.join(home, '.local', 'share'),
  XDG_STATE_HOME: path.join(home, '.local', 'state'),
  XDG_CACHE_HOME: path.join(home, '.cache'),
  ZDOTDIR: path.join(home, '.zdotdir'),
};
for (const dir of [userDataDir, ...Object.values(HOME_ENV)]) fs.mkdirSync(dir, { recursive: true });

const captureToken = randomBytes(32).toString('hex');

const PROJECT_NAME = 'horizon';
// The app shortens /Users/<name> to ~, and this one is nobody's home.
const codePath = '/Users/Shared/Code';
if (fs.existsSync(codePath)) {
  console.error(`${codePath} is already there. Move it, or remove it if an earlier run was cut off.`);
  process.exit(1);
}
fs.mkdirSync(codePath);
const projectPath = path.join(codePath, PROJECT_NAME);
const worktreesPath = path.join(codePath, `${PROJECT_NAME}-worktrees`);

// Sized for a half-split pane beside the sidebar (53 cols); anything wider
// wraps and tears.
const CLAUDE_RULE = '\x1b[38;5;240m' + '─'.repeat(52) + '\x1b[0m\r\n';
const CLAUDE_SCREEN = [
  '\x1b[38;5;245m>\x1b[0m \x1b[38;5;252mSplit the onboarding wizard into a stepper with\r\n',
  '  saved progress, and move the welcome copy into a\r\n',
  '  reusable intro component so the marketing site\r\n',
  '  can embed it too.\x1b[0m\r\n',
  '\r\n',
  "\x1b[38;5;252m⏺\x1b[0m I'll persist the step in localStorage first, then\r\n",
  '  lift the welcome copy out into its own component.\r\n',
  '\r\n',
  '\x1b[38;5;114m⏺\x1b[0m \x1b[1mEdit(src/onboarding/Stepper.tsx)\x1b[0m\r\n',
  '\x1b[38;5;244m  ⎿  Updated src/onboarding/Stepper.tsx with\x1b[0m\r\n',
  '\x1b[38;5;244m     15 additions and 5 removals\x1b[0m\r\n',
  '\r\n',
  '\x1b[38;5;114m⏺\x1b[0m \x1b[1mBash(npm test -- onboarding)\x1b[0m\r\n',
  '\x1b[38;5;244m  ⎿  Tests: 14 passed, 14 total\x1b[0m\r\n',
  '\r\n',
  '\x1b[38;5;204m✳\x1b[0m Sautéing… \x1b[38;5;244m(47s · ↓ 3.2k tokens)\x1b[0m\r\n',
  '\x1b[38;5;244m  ⎿  Tip: Use /btw to ask a quick side question\x1b[0m\r\n',
  '\r\n',
  CLAUDE_RULE,
  '\x1b[38;5;252m>\x1b[0m \x1b[7m \x1b[0m\r\n',
  CLAUDE_RULE,
  '  \x1b[38;5;179m⏵⏵ auto mode on\x1b[0m \x1b[38;5;244m· esc to interrupt\x1b[0m\r\n',
].join('');

const VITE_SCREEN = [
  '\r\n',
  '  \x1b[1mVITE v6.4.2\x1b[0m  ready in \x1b[1m412\x1b[0m ms\r\n\r\n',
  '  \x1b[38;5;108m➜\x1b[0m  \x1b[1mLocal\x1b[0m:   \x1b[38;5;75mhttp://localhost:5173/\x1b[0m\r\n',
  '  \x1b[38;5;108m➜\x1b[0m  \x1b[1mNetwork\x1b[0m: use --host to expose\r\n',
  '  \x1b[38;5;108m➜\x1b[0m  press \x1b[1mh + enter\x1b[0m to show help\r\n\r\n',
  '\x1b[38;5;244m11:52:18 AM\x1b[0m [vite] hmr update \x1b[38;5;108m/src/onboarding/Stepper.tsx\x1b[0m\r\n',
  '\x1b[38;5;244m11:52:19 AM\x1b[0m [vite] page reload \x1b[38;5;108msrc/routes/dashboard.tsx\x1b[0m\r\n',
].join('');

// What the preview scene's webview shows — the onboarding stepper the seeded
// agent narrative is building, served by a throwaway local HTTP server.
const PREVIEW_PAGE = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>Workspace · horizon</title>
<style>
  * { margin: 0; box-sizing: border-box; }
  ::-webkit-scrollbar { display: none; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, system-ui, sans-serif;
    background: #0e0f12; color: #dddee3; min-height: 100vh; font-size: 14px;
    -webkit-font-smoothing: antialiased;
  }
  header {
    display: flex; align-items: center; gap: 12px;
    padding: 10px 20px; border-bottom: 1px solid #ffffff0f; font-size: 13px;
  }
  .mark {
    width: 20px; height: 20px; border-radius: 5px; background: #2a2c33;
    color: #e6e7eb; font-size: 11px; font-weight: 700;
    display: grid; place-items: center;
  }
  .crumb { color: #83858e; }
  .crumb b { color: #dddee3; font-weight: 550; }
  .spacer { flex: 1; }
  .avatars { display: flex; }
  .avatar {
    width: 22px; height: 22px; border-radius: 50%; margin-left: -6px;
    border: 2px solid #0e0f12; background: #3b4252; color: #d5d8e0;
    font-size: 9px; font-weight: 600; display: grid; place-items: center;
  }
  main { max-width: 560px; margin: 0 auto; padding: 40px 24px 24px; }
  .step { font-size: 12px; color: #83858e; margin-bottom: 6px; }
  .bar { height: 2px; background: #24262c; border-radius: 1px; margin-bottom: 28px; }
  .bar i { display: block; height: 2px; width: 66%; background: #5f9bf5; border-radius: 1px; }
  h1 { font-size: 20px; font-weight: 600; letter-spacing: -0.01em; margin-bottom: 6px; }
  .sub { color: #9a9ca4; margin-bottom: 28px; line-height: 1.5; }
  .field { margin-bottom: 18px; }
  label { display: block; font-size: 12px; font-weight: 550; color: #b9bbc2; margin-bottom: 6px; }
  input, .select {
    width: 100%; padding: 8px 10px; border-radius: 7px; font-size: 14px;
    border: 1px solid #ffffff1a; background: #131418; color: #dddee3;
  }
  .url { display: flex; align-items: center; }
  .url input { border-radius: 7px 0 0 7px; border-right: none; text-align: right; padding-right: 2px; width: 40%; }
  .url .suffix {
    flex: 1; padding: 8px 10px 8px 2px; border: 1px solid #ffffff1a; border-left: none;
    border-radius: 0 7px 7px 0; background: #131418; color: #6d6f78;
  }
  .select { display: flex; justify-content: space-between; color: #dddee3; }
  .select span:last-child { color: #6d6f78; }
  .hint { font-size: 12px; color: #6d6f78; margin-top: 6px; }
  .row {
    display: flex; align-items: center; justify-content: space-between; gap: 16px;
    padding: 14px 0; margin-top: 6px; border-top: 1px solid #ffffff0f;
  }
  .row p { color: #9a9ca4; font-size: 12px; margin-top: 2px; }
  .toggle { width: 34px; height: 20px; border-radius: 10px; background: #5f9bf5; position: relative; flex-shrink: 0; }
  .toggle i { position: absolute; top: 2px; right: 2px; width: 16px; height: 16px; border-radius: 50%; background: #fff; }
  .actions { display: flex; justify-content: space-between; align-items: center; margin-top: 30px; }
  .back { color: #9a9ca4; background: none; border: none; font-size: 14px; }
  .continue {
    padding: 8px 18px; border: none; border-radius: 7px; font-size: 14px; font-weight: 600;
    background: #5f9bf5; color: #0b1018;
  }
  footer { max-width: 560px; margin: 0 auto; padding: 0 24px 32px; font-size: 12px; color: #6d6f78; }
</style>
</head>
<body>
  <header>
    <div class="mark">h</div>
    <span class="crumb">horizon / <b>Getting started</b></span>
    <div class="spacer"></div>
    <div class="avatars"><div class="avatar">MK</div><div class="avatar">JT</div><div class="avatar">+3</div></div>
  </header>
  <main>
    <div class="step">Step 2 of 3 · Workspace</div>
    <div class="bar"><i></i></div>
    <h1>Set up your workspace</h1>
    <div class="sub">This is where your team's projects and docs live. You can rename it any time.</div>
    <div class="field">
      <label for="name">Workspace name</label>
      <input id="name" value="Horizon HQ">
    </div>
    <div class="field">
      <label for="slug">Workspace URL</label>
      <div class="url"><input id="slug" value="horizon-hq"><span class="suffix">.usehorizon.app</span></div>
      <div class="hint">Lowercase letters, numbers, and dashes only.</div>
    </div>
    <div class="field">
      <label>Data region</label>
      <div class="select"><span>United States (us-east)</span><span>⌄</span></div>
    </div>
    <div class="row">
      <div>
        <label>Allow email domain sign-up</label>
        <p>Anyone with an @horizon.dev address can join without an invite.</p>
      </div>
      <div class="toggle"><i></i></div>
    </div>
    <div class="actions">
      <button class="back">Back</button>
      <button class="continue">Continue</button>
    </div>
  </main>
  <footer>You can change these later in Settings → Workspace.</footer>
</body>
</html>
`;

// The invoices page as the three invoice tasks leave it: the export button and
// a checkbox column, two rows picked. The task-ask scene opens it beside a chat.
const INVOICES_PAGE = fs.readFileSync(path.join(__dirname, 'invoicesPage.html'), 'utf8');

/** Narrower than CLAUDE_RULE: the lens scene gives this terminal a third of
 *  the split, 38 columns. */
const FEED_RULE = '\x1b[38;5;240m' + '─'.repeat(36) + '\x1b[0m\r\n';

// Wrapped to the rule's width for the same reason.
const FEED_SCREEN = [
  '\x1b[38;5;245m>\x1b[0m \x1b[38;5;252mAdd an activity feed to the\r\n',
  '  dashboard, polling the events\r\n',
  '  table so it keeps up.\x1b[0m\r\n',
  '\r\n',
  "\x1b[38;5;252m⏺\x1b[0m I'll add the query first, then\r\n",
  '  the component, then wire it in.\r\n',
  '\r\n',
  '\x1b[38;5;114m⏺\x1b[0m \x1b[1mWrite(src/api/activity.ts)\x1b[0m\r\n',
  '\x1b[38;5;244m  ⎿  Wrote 16 lines\x1b[0m\r\n',
  '\r\n',
  '\x1b[38;5;114m⏺\x1b[0m \x1b[1mEdit(src/dashboard/Dashboard.tsx)\x1b[0m\r\n',
  '\x1b[38;5;244m  ⎿  Updated with 11 additions\x1b[0m\r\n',
  '\r\n',
  '\x1b[38;5;204m✳\x1b[0m Simmering… \x1b[38;5;244m(1m 12s · ↓ 5.4k tokens)\x1b[0m\r\n',
  '\r\n',
  FEED_RULE,
  '\x1b[38;5;252m>\x1b[0m \x1b[7m \x1b[0m\r\n',
  FEED_RULE,
  '  \x1b[38;5;179m⏵⏵ auto mode on\x1b[0m \x1b[38;5;244m· esc to interrupt\x1b[0m\r\n',
].join('');

function startPreviewServer(port) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(req.url?.startsWith('/invoices') ? INVOICES_PAGE : PREVIEW_PAGE);
    });
    // The preferred port matches the seeded vite screen's printed URL; when
    // something real is already listening there, any free port still works.
    server.once('error', () => server.listen(0, '127.0.0.1', () => resolve(server)));
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

const SANDBOX_SCREEN = [
  '\x1b[38;5;75m╭─ horizon\x1b[0m \x1b[2m(sandbox)\x1b[0m \x1b[38;5;75m──────────────────────────────╮\x1b[0m\r\n',
  '\x1b[38;5;75m│\x1b[0m sandbox:~/horizon$ npm run check\r\n',
  '\x1b[38;5;75m│\x1b[0m \x1b[38;5;108m✓\x1b[0m tsc --noEmit\r\n',
  '\x1b[38;5;75m│\x1b[0m \x1b[38;5;108m✓\x1b[0m eslint src/\r\n',
  '\x1b[38;5;75m│\x1b[0m \x1b[38;5;108m✓\x1b[0m prettier --check src/\r\n',
  '\x1b[38;5;75m│\x1b[0m sandbox:~/horizon$ \x1b[5m▋\x1b[0m\r\n',
  '\x1b[38;5;75m╰──────────────────────────────────────────────╯\x1b[0m\r\n',
].join('');

// Labels mirror resolveTerminalLabel: a task's name if it has one, then its
// branch, then a script's name. The task name wins before anything else is
// consulted, so both of T-1's terminals carry it and their summaries are what
// tell them apart.
function buildTerminalSeeds() {
  return [
    {
      ptyId: 'capture-pty-1a',
      taskId: 1,
      label: 'Rework onboarding flow',
      summary: 'Editing onboarding stepper\u2026',
      status: 'thinking',
      worktreeBranch: 'rework-onboarding-flow-124',
      worktreePath: path.join(worktreesPath, 'T-1'),
      content: CLAUDE_SCREEN,
      planPath: path.join(worktreesPath, 'T-1', 'plans', 'rework-onboarding-flow.md'),
      planPanelOpen: true,
    },
    {
      ptyId: 'capture-pty-1b',
      taskId: 1,
      label: 'Rework onboarding flow',
      summary: 'Vite dev server',
      status: 'ready',
      worktreeBranch: 'rework-onboarding-flow-124',
      worktreePath: path.join(worktreesPath, 'T-1'),
      content: VITE_SCREEN,
    },
    {
      ptyId: 'capture-pty-2',
      taskId: 2,
      label: 'Add activity feed to dashboard',
      summary: 'Wiring the activity feed stream',
      status: 'thinking',
      worktreeBranch: 'dashboard-activity-feed-120',
      worktreePath: path.join(worktreesPath, 'T-2'),
      content: FEED_SCREEN,
    },
    {
      ptyId: 'capture-pty-3',
      taskId: 3,
      label: 'Polish invitation email template',
      summary: 'Invite email copy tightened',
      status: 'ready',
      worktreeBranch: 'invite-email-polish-119',
      worktreePath: path.join(worktreesPath, 'T-3'),
      content: CLAUDE_SCREEN,
    },
    {
      ptyId: 'capture-pty-4',
      taskId: 4,
      label: 'Refine CTA button hover states',
      summary: 'Aligning hover states with design tokens',
      status: 'thinking',
      worktreeBranch: 'cta-hover-states-121',
      worktreePath: path.join(worktreesPath, 'T-4'),
      sandboxProvider: 'nono',
      content: SANDBOX_SCREEN,
    },
  ];
}

/** Node builders for one transcript, timed in seconds from `start`. */
function transcript(start) {
  const at = (seconds) => start + seconds * 1000;
  const tool = (id, seconds, tool, title, extra = {}) => ({
    id,
    kind: 'tool_call',
    parentId: null,
    createdAt: at(seconds),
    tool,
    name: tool === 'command' ? 'Bash' : tool === 'edit' ? 'Edit' : 'Read',
    title,
    input: {},
    output: '',
    files: [],
    status: 'completed',
    ...extra,
  });
  const say = (id, seconds, text, status = 'completed') => ({
    id,
    kind: 'assistant_message',
    parentId: null,
    createdAt: at(seconds),
    text,
    status,
  });
  const user = (id, seconds, text, extra = {}) => ({
    id,
    kind: 'user_message',
    parentId: null,
    createdAt: at(seconds),
    text,
    attachments: [],
    delivery: 'prompt',
    ...extra,
  });
  return { at, tool, say, user };
}

const CHAT_CAPABILITIES = {
  images: true,
  steer: true,
  queue: true,
  interrupt: true,
  models: true,
  effort: true,
  modes: true,
  commands: true,
  fork: true,
  rewind: true,
  compact: true,
};

function chatInfo(id, { role = 'card', label, cwd, worktreePath = cwd, taskId = null, status, contextTokens }) {
  return {
    id,
    role,
    label,
    agent: 'claude',
    agentSessionId: 'capture',
    projectPath: '',
    cwd,
    worktreePath,
    sandbox: null,
    taskId,
    status,
    capabilities: CHAT_CAPABILITIES,
    model: 'opus',
    models: [{ id: 'opus', label: 'Opus' }],
    efforts: [],
    modes: [],
    commands: [],
    usage: { contextTokens, contextWindow: 200_000 },
  };
}

function cardChatSeed(taskId, label, branch, { status, nodes, contextTokens, unread }) {
  const ptyId = `capture-chat-${taskId}`;
  const worktreePath = path.join(worktreesPath, `T-${taskId}`);
  return {
    ptyId,
    taskId,
    label,
    worktreeBranch: branch,
    worktreePath,
    nodes,
    unread,
    info: chatInfo(ptyId, { label, cwd: worktreePath, taskId, status, contextTokens }),
  };
}

/**
 * Task 2's chat: a finished turn folded to one line above its reply, and a
 * follow-up still running. Timestamps are relative to the capture so the
 * durations read the same every run.
 */
function buildChatSeed() {
  const { at, tool, say, user } = transcript(Date.now() - 7 * 60_000);
  const nodes = [
    user('u1', 0, 'Add an activity feed to the dashboard. Poll the events table so it keeps up.'),
    {
      id: 'r1',
      kind: 'reasoning',
      parentId: null,
      createdAt: at(2),
      endedAt: at(11),
      text: 'The dashboard reads from the api layer, so the query belongs there.',
      status: 'completed',
    },
    tool('t1', 12, 'read', 'Read the dashboard layout'),
    tool('t2', 18, 'search', 'Find where events are stored'),
    say('s1', 25, "I'll add the query first, then the component, then wire it into the dashboard."),
    tool('t3', 31, 'edit', 'Add the activity query', { files: [{ path: 'src/api/activity.ts', change: 'add' }] }),
    tool('t4', 58, 'edit', 'Add the feed component', {
      files: [{ path: 'src/dashboard/ActivityFeed.tsx', change: 'add' }],
    }),
    tool('t5', 96, 'edit', 'Wire the feed into the dashboard', {
      files: [{ path: 'src/dashboard/Dashboard.tsx', change: 'modify' }],
    }),
    tool('t6', 130, 'command', 'Run the tests', { command: 'npm test', output: '14 passing', exitCode: 0 }),
    say(
      's2',
      214,
      'The feed is on the dashboard and refreshes every five seconds.\n\n' +
        '- **src/api/activity.ts** reads the newest 50 events\n' +
        '- **ActivityFeed.tsx** lists them, newest first\n\n' +
        'The tests pass. Should it stop polling while the tab is hidden?',
    ),
    user('u2', 300, 'Yes, pause it while the tab is hidden.'),
    tool('t7', 309, 'read', 'Read the polling hook'),
    tool('t8', 318, 'edit', 'Pause polling while the tab is hidden', {
      status: 'running',
      files: [{ path: 'src/dashboard/Dashboard.tsx', change: 'modify' }],
    }),
  ];
  return cardChatSeed(2, 'Add activity feed to dashboard', 'dashboard-activity-feed-120', {
    status: 'running',
    nodes,
    contextTokens: 41_000,
  });
}

// Tasks 13 to 15 in seedData.json: what Chat split the invoices work into.
const INVOICE_TASKS = {
  csv: { taskId: 13, label: 'Add CSV export to invoices table', branch: 'invoices-csv-export-126' },
  rows: { taskId: 14, label: 'Add per-row selection to invoices', branch: 'invoices-row-selection-127' },
  webhooks: { taskId: 15, label: 'Refactor billing webhook router', branch: 'billing-webhook-router-128' },
};

function invoiceChat(key, options) {
  const { taskId, label, branch } = INVOICE_TASKS[key];
  return cardChatSeed(taskId, label, branch, options);
}

function csvExportChat() {
  const { tool, say, user } = transcript(Date.now() - 5 * 60_000);
  return invoiceChat('csv', {
    status: 'idle',
    unread: true,
    contextTokens: 38_000,
    nodes: [
      user('u1', 0, 'Export the invoices table as CSV, with the filters that are applied.'),
      tool('t1', 4, 'read', 'Read the invoices table'),
      tool('t2', 11, 'edit', 'Add the CSV writer', { files: [{ path: 'src/invoices/exportCsv.ts', change: 'add' }] }),
      tool('t3', 40, 'edit', 'Add Export to the toolbar', {
        files: [{ path: 'src/invoices/InvoicesToolbar.tsx', change: 'modify' }],
      }),
      tool('t4', 66, 'command', 'Run the invoices tests', {
        command: 'npm test -- invoices',
        output: '22 passing',
        exitCode: 0,
      }),
      say(
        's1',
        92,
        'Export is in the invoices toolbar. It writes the rows the current filters show, with the column headers as they read on screen. The tests pass.',
      ),
    ],
  });
}

function rowSelectionChat() {
  const { tool, user } = transcript(Date.now() - 5 * 60_000);
  return invoiceChat('rows', {
    status: 'running',
    contextTokens: 52_000,
    nodes: [
      user('u1', 0, 'Let rows in the invoices table be selected one at a time, with a header checkbox for the page.'),
      tool('t1', 5, 'read', 'Read the invoices table'),
      tool('t2', 14, 'edit', 'Add a checkbox column', {
        files: [{ path: 'src/invoices/InvoicesTable.tsx', change: 'modify' }],
      }),
      tool('t3', 61, 'edit', 'Keep the selection across pages', {
        files: [{ path: 'src/invoices/useSelection.ts', change: 'add' }],
      }),
      tool('t4', 120, 'command', 'Run the invoices tests', { command: 'npm test -- invoices', status: 'running' }),
    ],
  });
}

const MIGRATE_ASK = {
  from: `capture-chat-${INVOICE_TASKS.webhooks.taskId}`,
  askId: 'capture-ask-1',
  command: 'npm run db:migrate',
  cwd: path.join(worktreesPath, `T-${INVOICE_TASKS.webhooks.taskId}`),
};

function webhookRouterChat({ asking }) {
  const { at, tool, say, user } = transcript(Date.now() - 5 * 60_000);
  const nodes = [
    user('u1', 0, 'Route billing webhooks by event type, and record each delivery so a retry is not handled twice.'),
    tool('t1', 6, 'read', 'Read the webhook handler'),
    tool('t2', 13, 'search', 'Find where deliveries are logged'),
    tool('t3', 25, 'edit', 'Split the router by event type', {
      files: [{ path: 'src/billing/webhooks/router.ts', change: 'modify' }],
    }),
    tool('t4', 71, 'edit', 'Add the deliveries migration', {
      files: [{ path: 'migrations/0042_webhook_deliveries.sql', change: 'add' }],
    }),
  ];
  if (!asking) {
    nodes.push(
      tool('t5', 98, 'edit', 'Skip deliveries already handled', {
        status: 'running',
        files: [{ path: 'src/billing/webhooks/router.ts', change: 'modify' }],
      }),
    );
  } else {
    nodes.push(
      say(
        's1',
        96,
        'The router now records each delivery in a **webhook_deliveries** table and skips one it has already handled. The tests need that table, so the migration has to run first.',
      ),
      tool('t5', 101, 'command', 'Ask to run the migration', {
        command: 'ouijit ask run --wait "npm run db:migrate"',
        status: 'running',
      }),
      {
        id: 'ask-capture-1',
        kind: 'ask',
        parentId: null,
        createdAt: at(102),
        askId: MIGRATE_ASK.askId,
        command: MIGRATE_ASK.command,
        name: MIGRATE_ASK.command,
        state: 'pending',
      },
    );
  }
  return invoiceChat('webhooks', { status: 'running', contextTokens: 47_000, nodes });
}

const INVOICES_PLAN = `# Invoices work

Three tasks in **horizon**, each on its own branch so they can be reviewed apart.

1. **Add CSV export to invoices table.** An Export CSV button in the toolbar, writing the rows the current filters show.
2. **Add per-row selection to invoices.** A checkbox column, and a header checkbox for the page.
3. **Refactor billing webhook router.** Route by event type, and record each delivery so a retry is skipped.

## Why apart

Export and selection both change \`InvoicesTable.tsx\`, but neither needs the other. Kept apart, export can ship while selection gets another pass, and whichever lands second rebases.

## What needs you

- Review each task as it moves to In Review.
- The webhook router needs \`npm run db:migrate\` before its tests pass. It will ask.
`;

/**
 * Chat's conversation that split the invoices work into tasks 13 to 15, and
 * heard back when the first finished its turn. It ends idle, the reply read.
 */
function buildHomeChatSeed() {
  const { tool, say, user } = transcript(Date.now() - 6 * 60_000);
  const id = 'home-capture';
  const project = '~/Code/horizon';
  const create = (n, seconds, key, prompt) => {
    const { label } = INVOICE_TASKS[key];
    return tool(`c${n}`, seconds, 'command', `Create ${label}`, {
      command: `ouijit task create "${label}" --prompt "${prompt}" --project ${project}`,
      output: `{"success":true,"task":{"taskNumber":${INVOICE_TASKS[key].taskId}}}`,
      exitCode: 0,
    });
  };
  const start = (n, seconds, key) =>
    tool(`s${n}`, seconds, 'command', `Start task ${INVOICE_TASKS[key].taskId}`, {
      command: `ouijit task start ${INVOICE_TASKS[key].taskId} --run-hook --project ${project}`,
      output: `{"success":true,"branch":"${INVOICE_TASKS[key].branch}"}`,
      exitCode: 0,
    });
  const nodes = [
    user(
      'u1',
      0,
      'Split the invoices work into tasks and start them. Keep the CSV export apart from the row selection.',
    ),
    create(1, 3, 'csv', 'Export the invoices table as CSV, with the filters that are applied.'),
    create(
      2,
      4,
      'rows',
      'Let rows in the invoices table be selected one at a time, with a header checkbox for the page.',
    ),
    create(
      3,
      5,
      'webhooks',
      'Route billing webhooks by event type, and record each delivery so a retry is not handled twice.',
    ),
    start(4, 7, 'csv'),
    start(5, 9, 'rows'),
    start(6, 12, 'webhooks'),
    say(
      'a1',
      14,
      'Started three tasks, each on its own branch: **Add CSV export to invoices table**, **Add per-row selection to invoices** and **Refactor billing webhook router**. I’ll tell you when one needs you.',
    ),
    user('w1', 260, `${INVOICE_TASKS.csv.label} (task 13 in horizon) finished its turn.`, {
      wake: true,
      notes: [{ kind: 'event', text: `${INVOICE_TASKS.csv.label} finished its turn` }],
    }),
    say('a2', 266, 'The CSV export is done and in review. Row selection is still running its tests.'),
  ];
  return {
    info: chatInfo(id, {
      role: 'home',
      label: 'Invoices work',
      cwd: '',
      worktreePath: null,
      status: 'idle',
      contextTokens: 24_000,
    }),
    nodes,
    others: [
      { id: 'home-capture-2', title: 'Release notes for 2.4' },
      { id: 'home-capture-3', title: 'Why CI is slow on main' },
    ],
    following: Object.values(INVOICE_TASKS).map((task) => task.taskId),
    plan: { filename: 'invoices-plan.md', markdown: INVOICES_PLAN },
  };
}

const RELEASE_CHAT = 'home-capture-release';

/** The three project chats the release was handed to, with the tasks each one started. */
const RELEASE_PROJECTS = [
  {
    id: 'capture-project-horizon',
    label: 'Invoices for 2.4',
    project: PROJECT_NAME,
    status: 'idle',
    minutes: 2,
    tasks: [
      {
        number: 13,
        name: 'Add CSV export to invoices table',
        branch: 'invoices-csv-export-126',
        review: true,
        pr: 214,
      },
      {
        number: 14,
        name: 'Add per-row selection to invoices',
        branch: 'invoices-row-selection-127',
        step: 'Running the invoices tests',
      },
      {
        number: 15,
        name: 'Refactor billing webhook router',
        branch: 'billing-webhook-router-128',
        status: 'needs-you',
      },
    ],
  },
  {
    id: 'capture-project-relay',
    label: 'Webhook retries',
    project: 'relay',
    status: 'working',
    step: 'Reviewing #88',
    tasks: [
      {
        number: 41,
        name: 'Retry failed deliveries',
        branch: 'retry-failed-deliveries-41',
        review: true,
        pr: 88,
      },
      {
        number: 42,
        name: 'Sign outgoing payloads',
        branch: 'sign-outgoing-payloads-42',
        step: 'Adding the signature header',
      },
    ],
  },
  {
    id: 'capture-project-handbook',
    label: '2.4 docs',
    project: 'handbook',
    status: 'idle',
    minutes: 6,
    tasks: [
      {
        number: 17,
        name: 'Document CSV export',
        branch: 'document-csv-export-17',
        step: 'Writing the export guide',
      },
    ],
  },
];

function buildReleaseChat() {
  const { tool, say, user } = transcript(Date.now() - 24 * 60_000);
  const open = ({ id, label, project }, seconds) =>
    tool(`o-${id}`, seconds, 'command', `Open ${label}`, {
      command: `ouijit chat open --project ~/Code/${project} --prompt -`,
      exitCode: 0,
    });
  const wake = (id, seconds, text) => user(id, seconds, text, { wake: true, notes: [{ kind: 'event', text }] });
  const nodes = [
    user('u1', 0, 'Get 2.4 ready: invoices in horizon, webhook retries in relay, and the docs for both.'),
    ...RELEASE_PROJECTS.map((project, i) => open(project, 4 + i * 3)),
    say('a1', 16, 'Each part has its own chat now, in **horizon**, **relay** and **handbook**. I’ll follow all three.'),
    wake('w1', 1080, 'Invoices for 2.4 finished its turn'),
    tool('t1', 1084, 'command', 'Read pull request 214', {
      command: 'gh pr view 214',
      exitCode: 0,
    }),
    tool('t2', 1088, 'command', 'Check its tests', {
      command: 'gh pr checks 214',
      exitCode: 0,
    }),
    say(
      'a2',
      1096,
      'CSV export is ready for you to review in #214. Row selection is still running its tests, and the webhook router needs you to approve a migration.',
    ),
    user('u2', 1290, 'Anything from last night?'),
    tool('t3', 1294, 'command', 'Read last night’s automation runs', {
      command: 'ouijit automation logs watch-ci-on-main',
      exitCode: 0,
    }),
    say(
      'a3',
      1302,
      'A test failed on main at 2:10. **Fix red main** made a card for it, and main has been green since.',
    ),
  ];
  return {
    info: chatInfo(RELEASE_CHAT, {
      role: 'home',
      label: 'Release 2.4',
      cwd: '',
      worktreePath: null,
      status: 'idle',
      contextTokens: 31_000,
    }),
    nodes,
    others: [
      { id: 'home-capture-2', title: 'Why CI is slow on main' },
      { id: 'home-capture-3', title: 'Dependency updates' },
    ],
    following: [],
  };
}

/** The project chats and their tasks' chats, for the sidebar's rows. */
function releaseChatSeeds() {
  const { user, say } = transcript(Date.now() - 23 * 60_000);
  return RELEASE_PROJECTS.flatMap(({ id, label, project, status, tasks }) => {
    const cwd = path.join(codePath, project);
    const seed = (ptyId, name, taskId, state, worktreePath, branch) => ({
      ptyId,
      taskId,
      projectPath: cwd,
      label: name,
      worktreePath,
      worktreeBranch: branch,
      nodes: [user('u1', 0, name), say('a1', 30, 'On it.')],
      info: chatInfo(ptyId, {
        label: name,
        cwd: worktreePath ?? cwd,
        worktreePath: worktreePath ?? null,
        taskId,
        status: state,
        contextTokens: 30_000,
      }),
    });
    return [
      ...tasks.map((task) =>
        seed(
          `capture-chat-${task.number}`,
          task.name,
          task.number,
          task.step ? 'running' : task.status ? 'awaiting' : 'idle',
          path.join(codePath, `${project}-worktrees`, `T-${task.number}`),
          task.branch,
        ),
      ),
      seed(id, label, null, status === 'working' ? 'running' : 'idle'),
    ];
  });
}

function buildOverviewSeed() {
  const now = Date.now();
  const minutesAgo = (minutes) => now - minutes * 60_000;
  const nextFive = Math.ceil(now / 300_000) * 300_000;
  const projectAt = (project) => path.join(codePath, project);
  const chat = (fields) => ({
    kind: 'chat',
    role: 'card',
    projectPath: null,
    taskNumber: null,
    automation: null,
    agent: 'claude',
    mode: 'auto',
    sandboxed: false,
    status: 'idle',
    step: null,
    subagents: [],
    background: [],
    context: 12,
    activeAt: minutesAgo(1),
    ...fields,
  });
  const automation = (id, name, project, fields) => ({
    key: `automation:${id}`,
    id,
    name,
    projectPath: project && projectAt(project),
    folder: path.join(userDataDir, 'automations', id),
    state: 'active',
    next: null,
    last: minutesAgo(3),
    needsYou: false,
    failing: false,
    triggers: [],
    lastSummary: null,
    agent: 'claude',
    ...fields,
  });
  const pr = (project, number, title, head, fields) => ({
    key: `${projectAt(project)}#pr${number}`,
    projectPath: projectAt(project),
    number,
    title,
    state: 'open',
    isDraft: false,
    head,
    base: 'main',
    additions: 186,
    deletions: 12,
    files: 5,
    checks: 'success',
    review: null,
    url: `https://github.com/acme/${project}/pull/${number}`,
    ...fields,
  });
  const taskSubject = (project, number) => `${projectAt(project)}#${number}`;
  const part = {
    host: 'local',
    name: 'This Mac',
    state: 'live',
    version: 1,
    chats: [
      chat({
        id: RELEASE_CHAT,
        role: 'home',
        label: 'Release 2.4',
        context: 15,
      }),
      ...RELEASE_PROJECTS.flatMap(({ id, label, project, status, step, minutes, tasks }) => [
        chat({
          id,
          label,
          projectPath: projectAt(project),
          status,
          step: step ?? null,
          activeAt: minutesAgo(minutes ?? 0),
        }),
        ...tasks.map((task) =>
          chat({
            id: `capture-chat-${task.number}`,
            label: task.name,
            projectPath: projectAt(project),
            taskNumber: task.number,
            status: task.status ?? (task.step ? 'working' : 'idle'),
            step: task.step ?? null,
            activeAt: minutesAgo(task.review ? 4 : 0),
            context: 19,
          }),
        ),
      ]),
    ],
    tasks: RELEASE_PROJECTS.flatMap(({ project, tasks }) =>
      tasks.map((task) => ({
        key: taskSubject(project, task.number),
        projectPath: projectAt(project),
        number: task.number,
        name: task.name,
        status: task.review ? 'in_review' : 'in_progress',
        branch: task.branch,
        mergeTarget: 'main',
        parentNumber: null,
        pr: task.pr ?? null,
        prs: task.pr ? [task.pr] : [],
        issue: null,
      })),
    ),
    automations: [
      automation('fix-red-main', 'Fix red main', PROJECT_NAME, {
        next: nextFive,
      }),
      automation('morning-brief', 'Morning brief', null, {
        next: now + 14 * 3_600_000,
      }),
      automation('review-handoff', 'Review handoff', PROJECT_NAME, {
        triggers: ['A task in horizon moves to In review'],
      }),
      automation('watch-ci-on-main', 'Watch CI on main', PROJECT_NAME, {
        next: nextFive,
        triggers: ['Every 5 minutes'],
        lastSummary: 'main is green: 412 tests pass',
      }),
    ],
    prs: [
      pr(PROJECT_NAME, 214, 'CSV export for invoices', 'invoices-csv-export-126'),
      pr('relay', 88, 'Retry failed deliveries', 'retry-failed-deliveries-41', {
        additions: 94,
        deletions: 31,
        files: 4,
        checks: 'pending',
      }),
    ],
    follows: RELEASE_PROJECTS.flatMap(({ id, project, tasks }) => [
      { subject: id, chat: RELEASE_CHAT },
      ...tasks.map((task) => ({
        subject: taskSubject(project, task.number),
        chat: id,
      })),
    ]),
  };
  return {
    snapshot: { parts: [part] },
    following: {
      [RELEASE_CHAT]: RELEASE_PROJECTS.map(({ id, label, project }) => ({
        chat: id,
        label,
        projectPath: projectAt(project),
      })),
    },
  };
}

/**
 * The Issues list with both trackers connected — the shot that shows one list
 * answering from two of them. Handed over ready-made: the capturing machine has
 * no `gh` and no Linear key, and the scene freezes the stores rather than
 * fetching.
 */
function buildIssuesSeed() {
  const hoursAgo = (hours) => new Date(Date.now() - hours * 3_600_000).toISOString();
  const person = (name, displayName) => ({ id: `user-${displayName}`, name, displayName });
  const state = (name, type, color) => ({ id: `state-${type}`, name, type, color });
  const linear = (identifier, title, over = {}) => ({
    id: `issue-${identifier}`,
    identifier,
    title,
    url: `https://linear.app/acme/issue/${identifier}`,
    createdAt: hoursAgo(296),
    updatedAt: hoursAgo(8),
    priority: 2,
    priorityLabel: 'High',
    state: state('Todo', 'unstarted', '#9aa4b2'),
    team: { id: 'team-eng', key: 'ENG', name: 'Engineering' },
    branchName: `mel/${identifier.toLowerCase()}`,
    assignee: person('Mel Ito', 'mel'),
    ...over,
  });
  const github = (number, title, author, updatedAt) => ({
    number,
    title,
    state: 'open',
    stateReason: null,
    author,
    createdAt: hoursAgo(344),
    updatedAt,
    url: `https://github.com/acme/widgets/issues/${number}`,
  });

  return {
    availability: { available: true, identity: { host: 'github.com', owner: 'acme', repo: 'widgets' } },
    inbox: { viewer: 'mel', needsReview: [], mine: [], others: [], next: null, draftCounts: {}, linkedTasks: {} },
    githubIssues: {
      assigned: [github(299, 'Terminal scroll jumps on resize', 'rowan', hoursAgo(30))],
      open: [
        github(291, 'Add a keyboard shortcut for the diff pane', 'jules', hoursAgo(50)),
        github(287, 'Worktree list is slow on very large repos', 'ada', hoursAgo(79)),
      ],
      assignedNext: null,
      openNext: null,
    },
    linear: {
      connected: true,
      viewer: { id: 'user-mel', name: 'Mel Ito', displayName: 'mel', workspaceId: 'ws', workspaceName: 'Acme' },
      storage: 'keychain',
      scope: { kind: 'repo-label', labelId: 'label-widgets', name: 'acme/widgets' },
      repoLabels: [{ id: 'label-widgets', name: 'acme/widgets' }],
      teams: [{ id: 'team-eng', key: 'ENG', name: 'Engineering', triageEnabled: true }],
    },
    linearGroups: {
      triage: [
        linear('ENG-318', 'Onboarding stalls on the second step', {
          state: state('Triage', 'triage', '#95a2b3'),
          assignee: undefined,
          updatedAt: hoursAgo(1),
        }),
      ],
      started: [
        linear('ENG-214', 'Rework the onboarding flow', {
          state: state('In Progress', 'started', '#f2c94c'),
          updatedAt: hoursAgo(3),
        }),
      ],
      assigned: [linear('ENG-231', 'Stream events into the activity feed', { updatedAt: hoursAgo(5) })],
      cycle: [
        linear('ENG-244', 'Tighten the invitation email copy', {
          assignee: person('Rowan Diaz', 'rowan'),
          priority: 3,
          priorityLabel: 'Medium',
          updatedAt: hoursAgo(24),
        }),
      ],
      next: { triage: null, started: null, assigned: null, cycle: null },
      cycleIsFallback: false,
      triageEnabled: true,
    },
  };
}

// Each scene is captured once per theme, as `<file>-light.png` and
// `<file>-dark.png`: the site and README pick one by color scheme, and
// scripts/docs-check.mjs reads these names from this file.
const SCENE_THEMES = ['light', 'dark'];

const RELEASE_SCENE = {
  scene: 'overview',
  needsProject: true,
  homeChat: buildReleaseChat(),
  chatSeeds: releaseChatSeeds(),
  overview: buildOverviewSeed(),
  settleMs: 3500,
};

const SCENES = [
  // First, while only the chats these two show are open.
  { ...RELEASE_SCENE, file: 'overview', sidebar: false, panelSplit: 0.67 },
  { ...RELEASE_SCENE, file: 'overview-sidebar', panelSplit: 0.68, sidebarWidth: 220 },
  {
    scene: 'automation',
    file: 'automation',
    needsProject: true,
    automation: 'Watch CI on main',
  },
  {
    scene: 'kanban',
    file: 'kanban',
    needsProject: true,
    seeds: buildTerminalSeeds(),
  },
  { scene: 'markdown', file: 'markdown', needsProject: true, settleMs: 1600 },
  {
    scene: 'preview',
    file: 'preview',
    needsProject: true,
    previewPtyId: 'capture-pty-1a',
    settleMs: 2500,
  },
  { scene: 'palette', file: 'palette', needsProject: true },
  {
    scene: 'diff',
    file: 'diff',
    needsProject: true,
    diffPtyId: 'capture-pty-1a',
    diffNote: {
      path: 'src/onboarding/Stepper.tsx',
      lineText: 'saveProgress(step + 1);',
      body: 'Clear the saved step when onboarding completes, or the next run resumes on the last step.',
    },
    settleMs: 2500,
  },
  // Six files over two named parts, one of them Dashboard.tsx twice: what the
  // flat file list cannot say. The test file is left out of the groups on
  // purpose, so the trailing part a lens claimed nothing of is in the shot.
  {
    scene: 'lens',
    file: 'lens',
    needsProject: true,
    diffPtyId: 'capture-pty-2',
    panelSplit: 0.64,
    diffLens: {
      name: 'Lead with what could break',
      instruction: 'Lead with what could break in production, then the code that only shapes what it looks like.',
      worktreePath: path.join(worktreesPath, 'T-2'),
      base: 'main',
      branch: 'dashboard-activity-feed-120',
      groups: [
        {
          title: 'Polling that outlives the page',
          summary: 'A five-second interval, and the unbounded query behind it.',
          slices: [{ path: 'src/dashboard/Dashboard.tsx', ranges: [[13, 18]] }, { path: 'src/api/activity.ts' }],
        },
        {
          title: 'The feed itself',
          summary: 'Rendering, once the events are in hand.',
          slices: [
            { path: 'src/dashboard/ActivityFeed.tsx' },
            { path: 'src/dashboard/Dashboard.tsx', ranges: [[28, 28]] },
            { path: 'src/dashboard/activity.css' },
          ],
        },
      ],
    },
    settleMs: 2500,
  },
  { scene: 'settings', file: 'settings', needsProject: true },
  {
    scene: 'chat',
    file: 'chat',
    needsProject: true,
    seeds: buildTerminalSeeds(),
    chatSeeds: [buildChatSeed()],
    settleMs: 1600,
  },
  {
    scene: 'home-chat',
    file: 'home-chat',
    needsProject: true,
    seeds: buildTerminalSeeds(),
    homeChat: buildHomeChatSeed(),
    chatSeeds: [csvExportChat(), rowSelectionChat(), webhookRouterChat({ asking: false })],
    settleMs: 2500,
  },
  {
    scene: 'task-ask',
    file: 'task-ask',
    needsProject: true,
    seeds: buildTerminalSeeds(),
    homeChat: buildHomeChatSeed(),
    chatSeeds: [webhookRouterChat({ asking: true }), csvExportChat(), rowSelectionChat()],
    ask: MIGRATE_ASK,
    previewPath: 'invoices',
    settleMs: 2500,
  },
  // Last: it turns the GitHub and Linear flags on, which every project page then shows.
  { scene: 'issues', file: 'issues', needsProject: true, issues: buildIssuesSeed() },
];

// One kanban shot per theme, joined into slanted bands — a single image that
// shows theming instead of a second full screenshot per theme.
const THEME_COMPOSITE = {
  file: 'themes.png',
  scene: 'kanban',
  themes: ['dark', 'custom:dracula', 'custom:sepia', 'light'],
};

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitForReady(userData, timeoutMs = 90_000) {
  const infoPath = path.join(userData, 'capture-info.json');
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (fs.existsSync(infoPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(infoPath, 'utf8'));
        if (parsed.port && parsed.pid) return parsed;
      } catch {
        // file is being written, retry
      }
    }
    await sleep(200);
  }
  throw new Error(`capture-info.json never appeared under ${userData} within ${timeoutMs}ms`);
}

async function postSnapshot(apiPort, payload, outPath, { mode, settleMs = 900 }) {
  const res = await fetch(`http://127.0.0.1:${apiPort}/api/capture/snapshot`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${captureToken}`,
    },
    body: JSON.stringify({ payload, outPath, settleMs, mode }),
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`snapshot ${payload.scene} → ${res.status}: ${body}`);
  }
  return res.json();
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  console.log('tempRoot:', tempRoot);

  // Read by launchable.cjs too, which otherwise hands back an Electron with no Dock icon.
  if (NATIVE) process.env.OUIJIT_E2E_HEADFUL = '1';
  const built = spawnSync(process.execPath, ['e2e/build.mjs'], {
    cwd: REPO_ROOT,
    stdio: 'inherit',
  });
  if (built.status !== 0) throw new Error('the app did not build');
  const require = createRequire(import.meta.url);
  const { MAIN, launchableElectron } = require('../../e2e/launchable.cjs');
  const child = spawn(
    launchableElectron() ?? String(require('electron')),
    [
      ...(NATIVE ? [] : ['-r', path.join(REPO_ROOT, 'e2e', 'silent.cjs')]),
      MAIN,
      '--no-sandbox',
      '--use-mock-keychain',
      '--force-device-scale-factor=2',
    ],
    {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        ...HOME_ENV,
        ...(!NATIVE && { OUIJIT_TEST_HIDDEN: '1' }),
        OUIJIT_CAPTURE_MODE: '1',
        OUIJIT_CAPTURE_TOKEN: captureToken,
        OUIJIT_CAPTURE_PROJECT_PATH: projectPath,
        OUIJIT_CAPTURE_PROJECT_NAME: PROJECT_NAME,
        OUIJIT_TEST_USER_DATA: userDataDir,
        OUIJIT_OUID_NODE: process.execPath,
      },
      stdio: 'inherit',
    },
  );

  let electronPid = null;
  let previewServer = null;
  let cleanedUp = false;
  const cleanup = async () => {
    if (cleanedUp) return;
    cleanedUp = true;
    previewServer?.close();
    if (KEEP) {
      console.log('OUIJIT_CAPTURE_KEEP=1 — leaving app + temp dir in place.');
      console.log('temp dir:', tempRoot);
      return;
    }
    for (const pid of [electronPid, child.pid].filter(Boolean)) {
      try {
        process.kill(pid, 'SIGTERM');
      } catch {}
    }
    await sleep(600);
    for (const pid of [electronPid, child.pid].filter(Boolean)) {
      if (pid && pidAlive(pid)) {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {}
      }
    }
    for (const made of [tempRoot, codePath]) {
      try {
        fs.rmSync(made, { recursive: true, force: true });
      } catch {}
    }
  };
  process.on('SIGINT', async () => {
    await cleanup();
    process.exit(130);
  });

  try {
    console.log('Waiting for app to boot\u2026');
    const info = await waitForReady(userDataDir);
    electronPid = info.pid;
    const apiPort = info.port;
    console.log('apiPort:', apiPort, 'electronPid:', info.pid, 'cgWindowId:', info.cgWindowId, 'bounds:', info.bounds);
    // Let the renderer settle before the first navigate
    await sleep(1500);

    previewServer = await startPreviewServer(5173);
    const previewUrl = `http://localhost:${previewServer.address().port}/`;

    const mode = NATIVE ? 'native' : 'content';
    const capture = async (payload, outPath, settleMs) => {
      const res = await postSnapshot(apiPort, payload, outPath, {
        mode,
        settleMs,
      });
      // macOS draws an inactive window with grey controls and a smaller shadow.
      if (res.data.active === false) {
        throw new Error(`${path.basename(outPath)} was taken with the window inactive; keep it in front and rerun`);
      }
      if (!NATIVE) fs.writeFileSync(outPath, frameShot(fs.readFileSync(outPath)));
      console.log(`   wrote ${path.relative(REPO_ROOT, outPath)} (${fs.statSync(outPath).size} bytes)`);
    };

    const only = process.env.OUIJIT_CAPTURE_SCENES?.split(',');
    for (const scene of SCENES) {
      if (only && !only.includes(scene.file)) continue;
      const payload = { scene: scene.scene };
      if (scene.needsProject) payload.projectPath = projectPath;
      if (scene.seeds) payload.terminalSeeds = scene.seeds;
      if (scene.diffPtyId) payload.diffPtyId = scene.diffPtyId;
      if (scene.diffLens) payload.diffLens = scene.diffLens;
      if (scene.panelSplit) payload.panelSplit = scene.panelSplit;
      if (scene.diffNote) payload.diffNote = scene.diffNote;
      if (scene.issues) payload.issues = scene.issues;
      if (scene.chatSeeds) payload.chatSeeds = scene.chatSeeds;
      if (scene.homeChat) payload.homeChat = scene.homeChat;
      if (scene.ask) payload.ask = scene.ask;
      if (scene.overview) payload.overview = scene.overview;
      if (scene.automation) payload.automation = scene.automation;
      if (scene.sidebar === false) payload.sidebar = false;
      if (scene.sidebarWidth) payload.sidebarWidth = scene.sidebarWidth;
      if (scene.previewPtyId) {
        payload.previewPtyId = scene.previewPtyId;
        payload.previewUrl = previewUrl;
      }
      if (scene.previewPath) payload.previewUrl = previewUrl + scene.previewPath;

      for (const theme of SCENE_THEMES) {
        const file = `${scene.file}-${theme}.png`;
        console.log(`→ ${file}`);
        await capture({ ...payload, theme }, path.join(OUT_DIR, file), scene.settleMs);
      }
    }

    if (only && !only.includes('themes')) {
      console.log('Done.');
      return;
    }
    console.log(`→ ${THEME_COMPOSITE.file}`);
    const slicePaths = [];
    for (const [i, theme] of THEME_COMPOSITE.themes.entries()) {
      const slicePath = path.join(tempRoot, `theme-${i}.png`);
      await capture(
        { scene: THEME_COMPOSITE.scene, projectPath, theme, terminalSeeds: buildTerminalSeeds() },
        slicePath,
        undefined,
      );
      slicePaths.push(slicePath);
    }
    const composed = composeDiagonalSlices(slicePaths.map((p) => decodePng(fs.readFileSync(p))));
    const compositePath = path.join(OUT_DIR, THEME_COMPOSITE.file);
    fs.writeFileSync(compositePath, encodePng(composed));
    console.log(`   wrote ${path.relative(REPO_ROOT, compositePath)} (${fs.statSync(compositePath).size} bytes)`);

    console.log('Done.');
  } catch (err) {
    console.error('capture failed:', err.message);
    process.exitCode = 1;
  } finally {
    await cleanup();
  }
}

main();
