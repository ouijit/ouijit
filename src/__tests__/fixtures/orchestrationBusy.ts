import type {
  OrchAutomation,
  OrchChat,
  OrchFollow,
  OrchPr,
  OrchSubagent,
  OrchTask,
  OrchestrationSnapshot,
} from '../../orchestration/types';

export const BUSY_PROJECTS = ['ouijit', 'amulet', 'meza', 'scratch-editor', 'heckasick'].map((name) => ({
  name: name === 'scratch-editor' ? 'Scratch' : name[0].toUpperCase() + name.slice(1),
  path: `/mock/${name}`,
}));

const STEPS = [
  'Read src/ouid/server.ts',
  'Edit ChatView.tsx',
  'Run the unit tests',
  'Search for the caller of resume()',
  'Edit sandbox profile',
  'Run the gate',
  'Read the failing check log',
  'Write the migration',
  'Review the diff',
  'Push the branch',
];

interface TaskOptions {
  status?: OrchTask['status'];
  pr?: string;
  state?: 'open' | 'draft' | 'merged';
  base?: string;
  big?: boolean;
  review?: 'needs review' | 'approved' | 'changes requested';
  checks?: 'passing' | 'failing' | 'running';
  working?: boolean;
  waiting?: boolean;
  step?: string;
  subs?: OrchSubagent[];
  agent?: false;
  loose?: boolean;
}

/**
 * A much busier Ouijit than anyone's, ported from the prototype's `busy.js`: three main chats, five
 * project chats, sixteen tasks across five projects and ninety in one, six automations. With
 * `followed`, the last project's chat follows all ninety; without, only the dozen it drives.
 */
export const MANY_PROJECTS = [
  'Billing portal',
  'Docs site',
  'Mobile app',
  'Design system',
  'Data pipeline',
  'Search service',
  'Admin console',
  'Marketing site',
  'Auth service',
  'Notifications',
  'Importer',
  'Analytics',
  'Support desk',
  'Onboarding',
].map((name) => ({ name, path: `/mock/${name.toLowerCase().replace(/ /g, '-')}` }));

/** `projects` adds a chat in each of MANY_PROJECTS, followed by the Overview main chat, or by nobody when `'loose'`. */
export function busySnapshot(
  now: number,
  { followed = true, projects }: { followed?: boolean; projects?: 'followed' | 'loose' } = {},
): OrchestrationSnapshot {
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const pick = <T>(a: readonly T[]): T => a[Math.floor(rnd() * a.length)];
  const P = (name: string) => `/mock/${name}`;
  const chats: OrchChat[] = [];
  const tasks: OrchTask[] = [];
  const prs: OrchPr[] = [];
  const follows: OrchFollow[] = [];
  const automations: OrchAutomation[] = [];

  const agent = (o: Partial<OrchChat> & Pick<OrchChat, 'id' | 'label' | 'role'>, working = false, waiting = false) => {
    const a: OrchChat = {
      kind: 'chat',
      projectPath: null,
      taskNumber: null,
      automation: null,
      sandboxed: rnd() >= 0.5,
      agent: pick(['claude', 'claude', 'claude', 'codex'] as const),
      mode: 'auto',
      status: waiting ? 'needs-you' : working ? 'working' : 'idle',
      step: null,
      subagents: [],
      background: [],
      context: Math.round(5 + rnd() * 70),
      activeAt: now - Math.round(rnd() * 4 * 3600e3),
      ...o,
    };
    if (working) a.step = a.step || pick(STEPS);
    chats.push(a);
    return a;
  };
  const sub = (title: string, type?: string): OrchSubagent => ({
    id: `k${Math.round(rnd() * 1e9)}`,
    title,
    agentType: type || 'general-purpose',
    startedAt: now - Math.round(rnd() * 600e3),
  });

  agent({ id: 'm1', label: 'Overview', role: 'home', step: 'Check in on the release tasks', context: 41 }, true);
  agent(
    {
      id: 'm2',
      label: 'Launch week',
      role: 'home',
      step: 'Draft the changelog from merged work',
      subagents: [sub('Collect merged pull requests', 'Explore')],
    },
    true,
  );
  agent({ id: 'm3', label: 'Research: pricing pages', role: 'home' });

  const chat = (
    id: string,
    label: string,
    project: string,
    main: string | null,
    o: Partial<OrchChat> = {},
    working = false,
    waiting = false,
  ) => {
    agent({ id, label, role: 'card', projectPath: P(project), ...o }, working, waiting);
    if (main) follows.push({ chat: main, subject: id });
  };
  chat('c1', 'Ouijit', 'ouijit', 'm1', { step: 'Brief the review task' }, true);
  if (projects) {
    MANY_PROJECTS.forEach(({ name, path }, i) =>
      chat(
        `x${i}`,
        name,
        path.slice('/mock/'.length),
        projects === 'followed' ? 'm1' : null,
        i % 3 === 0 ? { step: STEPS[i % STEPS.length] } : {},
        i % 3 === 0,
        i === 4,
      ),
    );
  }
  chat(
    'c2',
    'Amulet',
    'amulet',
    'm1',
    {
      step: 'Read the gate output',
      subagents: [sub('Check nono release notes', 'Explore'), sub('Audit profile floor tests')],
    },
    true,
  );
  chat('c3', 'Meza', 'meza', 'm2');
  chat('c4', 'Scratch', 'scratch-editor', 'm2', {}, false, true);
  chat('c5', 'heckasick', 'heckasick', null, { step: 'Start the next batch of tasks' }, true);

  let num = 700;
  const CHECKS = { passing: 'success', failing: 'failure', running: 'pending' } as const;
  const REVIEW = {
    'needs review': 'REVIEW_REQUIRED',
    approved: 'APPROVED',
    'changes requested': 'CHANGES_REQUESTED',
  } as const;
  const task = (chatId: string, project: string, name: string, o: TaskOptions = {}) => {
    const n = num++;
    const path = P(project);
    const branch = `${name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/-$/, '')}-${n}`;
    const t: OrchTask = {
      key: `${path}#${n}`,
      projectPath: path,
      number: n,
      name,
      status: o.status || 'in_progress',
      branch,
      mergeTarget: o.base || 'main',
      parentNumber: null,
      pr: null,
      issue: null,
    };
    if (o.pr) {
      const additions = Math.ceil(rnd() * (o.big ? 9000 : 900));
      const deletions = Math.ceil(rnd() * additions * 0.5);
      t.pr = 300 + n;
      prs.push({
        key: `${path}#pr${t.pr}`,
        projectPath: path,
        number: t.pr,
        title: o.pr,
        state: o.state === 'merged' ? 'merged' : 'open',
        isDraft: o.state === 'draft',
        head: branch,
        base: o.base || 'main',
        additions,
        deletions,
        files: Math.ceil(additions / 60),
        checks: CHECKS[o.checks || 'passing'],
        review: o.review ? REVIEW[o.review] : null,
        url: `https://github.com/mock/${project}/pull/${t.pr}`,
      });
    }
    tasks.push(t);
    if (!o.loose) follows.push({ chat: chatId, subject: t.key });
    if (o.agent !== false) {
      agent(
        {
          id: `t${n}`,
          label: name,
          role: 'card',
          projectPath: path,
          taskNumber: n,
          subagents: o.subs || [],
          step: o.step ?? null,
        },
        !!o.working,
        !!o.waiting,
      );
    }
    return t;
  };

  const a = task('c1', 'ouijit', 'ouid: background server for sessions', {
    pr: 'Run sessions in ouid, a background server',
    big: true,
    review: 'needs review',
  });
  task('c1', 'ouijit', 'Build Automations', {
    pr: 'Automations',
    state: 'draft',
    base: a.branch ?? 'main',
    big: true,
    working: true,
    step: 'Run the automation trial tests',
    subs: [sub('Trace the scheduler wake path', 'Explore')],
  });
  task('c1', 'ouijit', 'Orchestration view', {
    pr: 'A live view of coordinated work',
    state: 'draft',
    working: true,
    step: 'Edit OrchestrationCanvas.tsx',
  });
  task('c1', 'ouijit', 'Chat image caching', { pr: 'Reload a chat image when its file changes', checks: 'running' });
  task('c1', 'ouijit', 'Ouijit Wrapped', { status: 'in_review' });
  task('c1', 'ouijit', 'Dependabot round-up', { agent: false });
  const b = task('c2', 'amulet', 'Desktop agent apps', {
    pr: 'Sandbox desktop agent apps',
    big: true,
    working: true,
    step: 'Run the gate',
    subs: [sub('Read Cursor launch flags'), sub('Check Conductor helper paths', 'Explore')],
  });
  task('c2', 'amulet', 'User profile replaces the base', {
    pr: 'A user profile replaces the base profile',
    base: b.branch ?? 'main',
    checks: 'failing',
    waiting: true,
  });
  task('c2', 'amulet', 'Audit log viewer', { working: true, step: 'Write the migration' });
  task('c2', 'amulet', 'Move to Applications button', {
    pr: 'Offer to move the app to Applications',
    review: 'approved',
  });
  task('c3', 'meza', 'Channel access checks', {
    pr: 'Check channel access on every request',
    review: 'changes requested',
  });
  task('c3', 'meza', 'Mobile 0.4.26 release', { working: true, step: 'Read the failing check log' });
  task('c3', 'meza', 'Voice rooms', { pr: 'Voice rooms', state: 'draft', big: true });
  task('c4', 'scratch-editor', 'Quiet export', { pr: 'Export without the dialog', checks: 'passing' });
  task('c4', 'scratch-editor', 'Typing latency', { working: true, step: 'Search for the caller of resume()' });
  task('c5', 'heckasick', 'Landing page', {});

  const VERB = ['Port', 'Fix', 'Rewrite', 'Test', 'Document', 'Profile', 'Split', 'Rename', 'Remove', 'Add'];
  const THING = [
    'the importer',
    'checkout',
    'search',
    'the feed',
    'onboarding',
    'billing',
    'the editor',
    'exports',
    'notifications',
  ];
  for (let i = 0; i < 89; i++) {
    const name = `${VERB[i % VERB.length]} ${THING[i % THING.length]}${i >= 9 ? ` ${Math.floor(i / 9) + 1}` : ''}`;
    const o: TaskOptions =
      i < 7 ? { working: true } : i === 7 ? { waiting: true } : i === 8 ? { pr: name, checks: 'failing' } : {};
    if (i >= 12 && !followed) o.loose = true;
    if (i % 4 === 0 && !o.pr) {
      o.pr = name;
      if (i % 12 === 0) o.state = 'draft';
    }
    task('c5', 'heckasick', name, o);
  }

  const auto = (
    id: string,
    name: string,
    project: string | null,
    chatId: string | null,
    o: Partial<OrchAutomation> = {},
  ) => {
    automations.push({
      key: `automation:${id}`,
      id,
      name,
      projectPath: project ? P(project) : null,
      folder: `/automations/${id}`,
      state: 'active',
      next: now + Math.round(rnd() * 20 * 3600e3),
      last: now - Math.round(rnd() * 20 * 3600e3),
      needsYou: false,
      failing: false,
      triggers: [pick(['Every day at 9:00', 'Every 30 minutes', 'Weekdays at 8:00', 'When a pull request changes'])],
      lastSummary: pick(['Nothing new since yesterday.', 'Opened two cards for new reports.', 'All checks green.']),
      agent: 'claude',
      ...o,
    });
    if (chatId) follows.push({ chat: chatId, subject: `automation:${id}` });
  };
  auto('a1', 'Morning brief', null, 'm1');
  auto('a2', 'Inbox triage', null, null, { state: 'running' });
  auto('a3', 'Competitor gaps', 'ouijit', 'c1');
  auto('a4', 'Automations dogfood check-in', 'ouijit', null);
  auto('a5', 'Nightly gate', 'amulet', 'c2', {
    state: 'failed',
    failing: true,
    lastSummary: 'The gate failed on the profile floor tests.',
  });
  auto('a6', 'Meza PR sentinel', 'meza', 'c3', { needsYou: true });

  return {
    parts: [{ host: 'local', name: 'This Mac', state: 'live', version: 1, chats, tasks, automations, prs, follows }],
  };
}
