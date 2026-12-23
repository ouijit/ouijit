import * as fs from 'node:fs';
import * as path from 'node:path';
import type { World } from '../harness/ouid';

/**
 * A `gh` that answers as GitHub does for one repository, acme/app, signed in
 * as `me`: 120 pull requests and 45 issues, paged as GraphQL connections page
 * them, and `gh pr list --json` returning only the fields asked for. It goes
 * first on the PATH the world's login shell gives the server.
 *
 * Writes land as GitHub lands them, and later reads see them: a review, a
 * reply or a comment joins the pull request's timeline and threads, a merge or
 * a close moves its state, and `gh pr create` opens one only for a branch the
 * remote has. What GitHub refuses comes back as gh prints it: the response
 * body on stdout, `gh: <message> (HTTP <status>)` on stderr, exit 1.
 *
 * Everything lives in `state.json` beside it, since every call is a new
 * process: `moveOnNextPage` puts a row at the front when the next page is read,
 * as a row updated mid-read jumps ahead of the cursor.
 */
export interface FakeGh {
  dir: string;
  moveOnNextPage(number: number): void;
  restoreOrder(): void;
  calls(): string[][];
  /** Every call that changed something on GitHub, with the JSON it sent on stdin. */
  writes(): { args: string[]; body?: Record<string, unknown> }[];
  /** Sets fields on a pull request as GitHub would report them, e.g. a head commit or a base branch. */
  setPull(number: number, fields: Record<string, unknown>): void;
  /** Where the pull request stands with its merge queue: `queued` in it, `auto` waiting on auto-merge. */
  setQueue(number: number, place: 'queued' | 'auto' | null): void;
  /** The bare repository `gh pr create` checks for the head branch, as GitHub has its own copy of what was pushed. */
  setRemote(bareRepo: string): void;
}

const script = String.raw`
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const dir = __dirname;
const statePath = path.join(dir, 'state.json');
const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
const save = () => fs.writeFileSync(statePath, JSON.stringify(state));
const args = process.argv.slice(2);
fs.appendFileSync(path.join(dir, 'calls.log'), JSON.stringify(args) + '\n');
const input = args.includes('--input') ? fs.readFileSync(0, 'utf8') : null;
const out = (value) => process.stdout.write(JSON.stringify(value) + '\n');
const fail = (message) => {
  process.stderr.write(message + '\n');
  process.exit(1);
};
const httpFail = (status, message, errors) => {
  out({ message, ...(errors && { errors }), documentation_url: 'https://docs.github.com/rest', status: String(status) });
  fail('gh: ' + message + ' (HTTP ' + status + ')');
};
const wrote = (body) =>
  fs.appendFileSync(path.join(dir, 'writes.log'), JSON.stringify({ args, ...(body !== undefined && { body }) }) + '\n');
const nextId = () => {
  state.nextId += 1;
  save();
  return state.nextId;
};
const isPull = (n) => state.pulls.includes(n);

if (args[0] === '--version') {
  process.stdout.write('gh version 2.60.0 (2024-10-01)\n');
  process.exit(0);
}
if (args[0] === 'auth' && args[1] === 'status') process.exit(0);

const STATES = ['OPEN', 'CLOSED', 'MERGED'];
const pullState = (n) => STATES[(n - 1) % 3];
const issueState = (n) => ((n - 1) % 3 === 0 ? 'CLOSED' : 'OPEN');
const actor = (login) => ({ login, avatarUrl: 'https://avatars/' + login });
const stamp = '2026-12-01T00:00:00Z';
const author = (n) => actor(n === 1 ? 'me' : 'someone');

function pull(n) {
  return { ...basePull(n), ...state.overrides[n] };
}

function basePull(n) {
  return {
    number: n,
    title: 'PR ' + n,
    state: pullState(n),
    isDraft: false,
    url: 'https://github.com/acme/app/pull/' + n,
    createdAt: stamp,
    updatedAt: stamp,
    additions: 1,
    deletions: 0,
    changedFiles: 1,
    reviewDecision: n === 4 ? 'REVIEW_REQUIRED' : null,
    headRefName: 'branch-' + n,
    baseRefName: 'main',
    isCrossRepository: false,
    author: author(n),
    comments: { totalCount: 0 },
    labels: { nodes: [] },
    commits: { nodes: [{ commit: { statusCheckRollup: n === 4 ? { state: 'PENDING', contexts: { nodes: [] } } : null } }] },
  };
}

function issue(n) {
  return {
    number: n,
    title: 'Issue ' + n,
    state: issueState(n),
    stateReason: null,
    url: 'https://github.com/acme/app/issues/' + n,
    createdAt: stamp,
    updatedAt: stamp,
    author: actor('someone'),
  };
}

function page(order, stateOf, make, query, vars) {
  const moving = state.moveOnNextPage;
  if (vars.after && moving != null && order.includes(moving)) {
    order.splice(order.indexOf(moving), 1);
    order.unshift(moving);
    state.moveOnNextPage = null;
    save();
  }
  const states = /states: \[([A-Z,]+)\]/.exec(query)[1].split(',');
  const first = Number(vars.first);
  if (first > 100) fail('gh: first must be at most 100');
  const matching = order.filter((n) => states.includes(stateOf(n)));
  const start = vars.after ? Number(vars.after) : 0;
  return {
    totalCount: matching.length,
    nodes: matching.slice(start, start + first).map(make),
    pageInfo: { hasNextPage: start + first < matching.length, endCursor: String(start + first) },
  };
}

function graphql() {
  let query = '';
  const vars = {};
  for (let i = 2; i < args.length; i += 2) {
    const [key, ...rest] = args[i + 1].split('=');
    const value = rest.join('=');
    if (key === 'query') query = value;
    else vars[key] = args[i] === '-F' ? (value === 'true' ? true : value === 'false' ? false : Number(value)) : value;
  }
  if (query.includes('__type(name: "PullRequest")')) {
    return { pullRequest: { fields: [{ name: 'number' }] }, timelineItem: { enumValues: [] } };
  }
  if (query.includes('issue(number: $number)')) {
    const n = Number(vars.number);
    const found = n >= 1 && n <= 45;
    return {
      viewer: actor('me'),
      repository: {
        issue: found
          ? {
              ...issue(n),
              body: 'It broke.',
              comments: { totalCount: 1 },
              labels: { nodes: [{ name: 'bug', color: 'ff0000' }] },
              assignees: { nodes: [{ login: 'me' }] },
              timelineItems: {
                nodes: [
                  { __typename: 'IssueComment', id: 'c1', databaseId: 7, body: 'Same here', createdAt: stamp, url: 'https://github.com/acme/app/issues/' + n + '#c1', viewerCanDelete: false, author: actor('someone') },
                  { __typename: 'ClosedEvent', id: 'e1', createdAt: stamp, actor: actor('me') },
                ],
              },
            }
          : null,
      },
    };
  }
  if (query.includes('isInMergeQueue')) {
    const n = Number(vars.number);
    if (!isPull(n)) return { repository: { pullRequest: null } };
    const place = state.queue[n];
    return {
      repository: {
        pullRequest: { id: 'PR_' + n, isInMergeQueue: place === 'queued', autoMergeRequest: place === 'auto' ? { enabledAt: stamp } : null },
      },
    };
  }
  if (query.includes('resolveReviewThread') || query.includes('unresolveReviewThread')) {
    const id = vars.threadId;
    if (!threadExists(id)) return { errors: [{ type: 'NOT_FOUND', message: "Could not resolve to a node with the global id of '" + id + "'" }] };
    const resolved = !query.includes('unresolveReviewThread');
    state.resolved[id] = resolved;
    save();
    wrote();
    return { [resolved ? 'resolveReviewThread' : 'unresolveReviewThread']: { thread: { id, isResolved: resolved } } };
  }
  if (query.includes('dequeuePullRequest') || query.includes('disablePullRequestAutoMerge')) {
    const n = Number(String(vars.id).replace('PR_', ''));
    const wanted = query.includes('dequeuePullRequest') ? 'queued' : 'auto';
    if (state.queue[n] !== wanted) {
      return { errors: [{ type: 'UNPROCESSABLE', message: wanted === 'queued' ? 'Pull request is not in the merge queue' : 'Auto merge is not enabled' }] };
    }
    state.queue[n] = null;
    save();
    wrote();
    return { [query.includes('dequeuePullRequest') ? 'dequeuePullRequest' : 'disablePullRequestAutoMerge']: { clientMutationId: null } };
  }
  if (query.includes('pullRequest(number: $number)')) {
    const n = Number(vars.number);
    if (!isPull(n)) return { viewer: actor('me'), repository: { pullRequest: null } };
    const gone = (kind, id) => state.deleted.includes(kind + ':' + id);
    const seed = {
      id: 't1', path: 'auth.ts', line: 2, diffSide: 'RIGHT',
      comments: [{ id: 'rc1', databaseId: 11, body: 'Why?', createdAt: stamp, url: 'https://github.com/acme/app/pull/' + n + '#rc1', line: 2, viewerCanDelete: true, author: actor('someone') }],
    };
    const threads = [seed, ...(state.threads[n] || [])].map((t) => ({
      id: t.id, isResolved: !!state.resolved[t.id], isOutdated: false, path: t.path, line: t.line, originalLine: t.line, diffSide: t.diffSide,
      comments: {
        nodes: [...t.comments, ...t.comments.flatMap((c) => state.replies[n + ':' + c.databaseId] || [])]
          .filter((c) => !gone('review', c.databaseId))
          .map((c) => ({ originalLine: c.line, ...c })),
      },
    }));
    return {
      viewer: actor('me'),
      repository: {
        pullRequest: {
          body: 'Fixes the login.',
          headRefOid: 'h'.repeat(40),
          baseRefOid: 'b'.repeat(40),
          mergeStateStatus: 'BLOCKED',
          ...pull(n),
          mergeable: 'MERGEABLE',
          viewerCanUpdate: true,
          viewerCanMergeAsAdmin: false,
          reviewThreads: { nodes: threads },
          timelineItems: {
            nodes: [
              { __typename: 'PullRequestReview', id: 'r1', body: '', state: 'COMMENTED', createdAt: stamp, url: 'x', author: actor('someone') },
              { __typename: 'PullRequestReview', id: 'r2', body: '', state: 'APPROVED', createdAt: stamp, url: 'https://github.com/acme/app/pull/' + n + '#r2', author: actor('someone') },
              ...(state.timeline[n] || []).filter((item) => !(item.__typename === 'IssueComment' && gone('issue', item.databaseId))),
            ],
          },
          commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS', contexts: { nodes: [{ __typename: 'CheckRun', name: 'test', conclusion: 'SUCCESS', status: 'COMPLETED', detailsUrl: 'https://ci/1' }, { __typename: 'StatusContext', context: 'lint', state: 'SUCCESS', targetUrl: null }] } } } }] },
        },
      },
    };
  }
  if (/\b[nhb]\d+: (issueOrPullRequest|pullRequests)/.test(query)) {
    const repository = { defaultBranchRef: { name: 'main' } };
    const newest = (a, b) => b.updatedAt.localeCompare(a.updatedAt);
    for (const [key, value] of Object.entries(vars)) {
      const kind = /^([nhb])\d+$/.exec(key)?.[1];
      const all = state.pulls.map(pull);
      if (kind === 'n') repository[key] = isPull(value) ? pull(value) : null;
      if (kind === 'h') repository[key] = { nodes: all.filter((p) => p.headRefName === value && p.state !== 'CLOSED').sort(newest).slice(0, 5) };
      if (kind === 'b') repository[key] = { nodes: all.filter((p) => p.baseRefName === value && p.state === 'OPEN').slice(0, 10) };
    }
    return { viewer: actor('me'), repository };
  }
  if (query.includes('pullRequests(')) {
    const connection = page(state.pulls, (n) => pull(n).state, pull, query, vars);
    return {
      ...(vars.firstPage && {
        viewer: actor('me'),
        reviewRequested: { nodes: [{ number: 4 }, {}] },
      }),
      repository: {
        ...(vars.firstPage && { defaultBranchRef: { name: 'main' } }),
        pullRequests: connection,
      },
    };
  }
  if (query.includes('issues(')) {
    return { repository: { issues: page(state.issues, issueState, issue, query, vars) } };
  }
  fail('gh: unexpected query ' + query);
}

function threadExists(id) {
  return id === 't1' || Object.values(state.threads).some((threads) => threads.some((t) => t.id === id));
}

function reviewComment(id) {
  if (id === 11) return true;
  return Object.values(state.threads).some((threads) => threads.some((t) => t.comments.some((c) => c.databaseId === id)));
}

const REVIEW_STATES = { APPROVE: 'APPROVED', REQUEST_CHANGES: 'CHANGES_REQUESTED', COMMENT: 'COMMENTED' };
const PR_FILES = ['auth.ts'];

function rest() {
  const route = args[1].split('?')[0];
  const method = args.includes('--method') ? args[args.indexOf('--method') + 1] : 'GET';
  const body = input ? JSON.parse(input) : undefined;
  const at = (pattern) => pattern.exec(route);
  if (!route.startsWith('repos/acme/app/')) httpFail(404, 'Not Found');
  let m;
  if (method === 'GET' && (m = at(/^repos\/acme\/app\/pulls\/(\d+)\/files$/))) {
    if (!isPull(Number(m[1]))) httpFail(404, 'Not Found');
    return out([PR_FILES.map((filename) => ({ filename, status: 'modified', additions: 1, deletions: 0 }))]);
  }
  if (method === 'POST' && (m = at(/^repos\/acme\/app\/pulls\/(\d+)\/reviews$/))) {
    const n = Number(m[1]);
    if (!isPull(n)) httpFail(404, 'Not Found');
    if (!REVIEW_STATES[body.event]) httpFail(422, 'Unprocessable Entity', ['Event is not included in the list']);
    if (body.event !== 'COMMENT' && pull(n).author.login === 'me') {
      httpFail(422, 'Unprocessable Entity', ['Review Can not ' + (body.event === 'APPROVE' ? 'approve' : 'request changes on') + ' your own pull request']);
    }
    const comments = body.comments || [];
    for (const c of comments) {
      if (!PR_FILES.includes(c.path)) httpFail(422, 'Unprocessable Entity', ['Path could not be resolved']);
      if (typeof c.line !== 'number' || !['LEFT', 'RIGHT'].includes(c.side)) httpFail(422, 'Unprocessable Entity', ['Line could not be resolved']);
    }
    const id = nextId();
    const url = 'https://github.com/acme/app/pull/' + n + '#pullrequestreview-' + id;
    (state.timeline[n] = state.timeline[n] || []).push({ __typename: 'PullRequestReview', id: 'PRR_' + id, body: body.body || '', state: REVIEW_STATES[body.event], createdAt: stamp, url, author: actor('me') });
    for (const c of comments) {
      const commentId = nextId();
      (state.threads[n] = state.threads[n] || []).push({
        id: 'PRRT_' + commentId, path: c.path, line: c.line, diffSide: c.side,
        comments: [{ id: 'PRRC_' + commentId, databaseId: commentId, body: c.body, createdAt: stamp, url: url + 'c' + commentId, line: c.line, viewerCanDelete: true, author: actor('me') }],
      });
    }
    save();
    wrote(body);
    return out({ id, node_id: 'PRR_' + id, user: { login: 'me' }, body: body.body || '', state: REVIEW_STATES[body.event], html_url: url, submitted_at: stamp });
  }
  if (method === 'POST' && (m = at(/^repos\/acme\/app\/pulls\/(\d+)\/comments\/(\d+)\/replies$/))) {
    const n = Number(m[1]);
    const to = Number(m[2]);
    if (!isPull(n) || !reviewComment(to) || state.deleted.includes('review:' + to)) httpFail(404, 'Not Found');
    if (!body || !body.body) httpFail(422, 'Unprocessable Entity', ['Body is missing']);
    const id = nextId();
    const url = 'https://github.com/acme/app/pull/' + n + '#discussion_r' + id;
    (state.replies[n + ':' + to] = state.replies[n + ':' + to] || []).push({ id: 'PRRC_' + id, databaseId: id, body: body.body, createdAt: stamp, url, line: 2, viewerCanDelete: true, author: actor('me') });
    save();
    wrote(body);
    return out({ id, in_reply_to_id: to, body: body.body, html_url: url, user: { login: 'me' } });
  }
  if (method === 'POST' && (m = at(/^repos\/acme\/app\/issues\/(\d+)\/comments$/))) {
    const n = Number(m[1]);
    if (!isPull(n) && !(n >= 1 && n <= 45)) httpFail(404, 'Not Found');
    if (!body || !body.body) httpFail(422, 'Unprocessable Entity', ['Body is missing']);
    const id = nextId();
    const url = 'https://github.com/acme/app/pull/' + n + '#issuecomment-' + id;
    (state.timeline[n] = state.timeline[n] || []).push({ __typename: 'IssueComment', id: 'IC_' + id, databaseId: id, body: body.body, createdAt: stamp, url, viewerCanDelete: true, author: actor('me') });
    save();
    wrote(body);
    return out({ id, body: body.body, html_url: url, user: { login: 'me' } });
  }
  if (method === 'DELETE' && (m = at(/^repos\/acme\/app\/(issues|pulls)\/comments\/(\d+)$/))) {
    const kind = m[1] === 'pulls' ? 'review' : 'issue';
    const id = Number(m[2]);
    const exists =
      kind === 'review'
        ? reviewComment(id) || Object.values(state.replies).some((rs) => rs.some((r) => r.databaseId === id))
        : id === 7 || Object.values(state.timeline).some((items) => items.some((i) => i.databaseId === id));
    if (!exists || state.deleted.includes(kind + ':' + id)) httpFail(404, 'Not Found');
    if (kind === 'issue' && id === 7) httpFail(403, 'Must have admin rights to Repository.');
    state.deleted.push(kind + ':' + id);
    save();
    wrote();
    return;
  }
  httpFail(404, 'Not Found');
}

function flag(name) {
  const at = args.indexOf(name);
  return at < 0 ? undefined : args[at + 1];
}

function prCreate() {
  if (flag('--repo') !== 'acme/app') fail('GraphQL: Could not resolve to a Repository with the name ' + flag('--repo'));
  const head = flag('--head');
  const base = flag('--base') || 'main';
  const sha = state.remote
    ? spawnSync('git', ['--git-dir', state.remote, 'rev-parse', '--verify', '--quiet', 'refs/heads/' + head], { encoding: 'utf8' }).stdout.trim()
    : '';
  if (!sha) {
    fail('pull request create failed: GraphQL: Head sha can\'t be blank, Base sha can\'t be blank, No commits between ' + base + ' and ' + head + ', Head ref must be a branch (createPullRequest)');
  }
  const open = state.pulls.map(pull).find((p) => p.headRefName === head && p.baseRefName === base && p.state === 'OPEN');
  if (open) fail('a pull request for branch "' + head + '" into branch "' + base + '" already exists:\n' + open.url);
  const n = Math.max(...state.pulls) + 1;
  state.pulls.push(n);
  state.overrides[n] = {
    title: flag('--title'), body: flag('--body'), headRefName: head, baseRefName: base, headRefOid: sha,
    isDraft: args.includes('--draft'), author: actor('me'), url: 'https://github.com/acme/app/pull/' + n,
  };
  save();
  wrote();
  process.stdout.write('https://github.com/acme/app/pull/' + n + '\n');
}

function prMerge() {
  const n = Number(args[2]);
  if (flag('--repo') !== 'acme/app' || !isPull(n)) fail('GraphQL: Could not resolve to a PullRequest with the number of ' + n + '. (repository.pullRequest)');
  const p = pull(n);
  if (p.state !== 'OPEN') fail('X Pull request acme/app#' + n + ' (' + p.title + ') can\'t be merged because it is ' + p.state.toLowerCase());
  const method = ['--merge', '--squash', '--rebase'].find((f) => args.includes(f));
  if (!method) {
    if (!state.mergeQueue) fail('--merge, --rebase, or --squash required when not running interactively');
    state.queue[n] = 'queued';
    save();
    wrote();
    return;
  }
  if ((p.mergeStateStatus || 'BLOCKED') === 'BLOCKED' && !args.includes('--admin')) {
    fail('X Pull request acme/app#' + n + ' is not mergeable: the base branch policy prohibits the merge.\nTo have the pull request merged after all the requirements have been met, add the \`--auto\` flag.\nTo use administrator privileges to immediately merge the pull request, add the \`--admin\` flag.');
  }
  state.overrides[n] = { ...state.overrides[n], state: 'MERGED' };
  (state.timeline[n] = state.timeline[n] || []).push({ __typename: 'MergedEvent', id: 'ME_' + nextId(), createdAt: stamp, url: p.url, actor: actor('me') });
  save();
  wrote();
}

function prClose() {
  const n = Number(args[2]);
  if (flag('--repo') !== 'acme/app' || !isPull(n)) fail('GraphQL: Could not resolve to a PullRequest with the number of ' + n + '. (repository.pullRequest)');
  const p = pull(n);
  if (p.state === 'MERGED') fail('X Pull request acme/app#' + n + ' (' + p.title + ') can\'t be closed because it was already merged');
  if (p.state === 'CLOSED') {
    process.stderr.write('! Pull request acme/app#' + n + ' (' + p.title + ') is already closed\n');
    return;
  }
  state.overrides[n] = { ...state.overrides[n], state: 'CLOSED' };
  (state.timeline[n] = state.timeline[n] || []).push({ __typename: 'ClosedEvent', id: 'CE_' + nextId(), createdAt: stamp, actor: actor('me') });
  save();
  wrote();
}

if (args[0] === 'api' && args[1] === 'graphql') {
  const data = graphql();
  out(data && data.errors ? { data: null, errors: data.errors } : { data });
} else if (args[0] === 'api') {
  rest();
} else if (args[0] === 'pr' && args[1] === 'create') {
  prCreate();
} else if (args[0] === 'pr' && args[1] === 'merge') {
  prMerge();
} else if (args[0] === 'pr' && args[1] === 'close') {
  prClose();
} else if (args[0] === 'pr' && args[1] === 'list') {
  const fields = args[args.indexOf('--json') + 1].split(',');
  const head = args.includes('--head') ? args[args.indexOf('--head') + 1] : null;
  const rows = state.pulls
    .map(pull)
    .filter((p) => (head ? p.headRefName === head : p.state === 'OPEN'))
    .map((p) => Object.fromEntries(fields.map((f) => [f, p[f]])));
  out(rows);
} else {
  fail('gh: unknown command ' + args.join(' '));
}
`;

const initialState = () => ({
  pulls: Array.from({ length: 120 }, (_, i) => i + 1),
  issues: Array.from({ length: 45 }, (_, i) => i + 1),
  moveOnNextPage: null as number | null,
  overrides: {} as Record<number, Record<string, unknown>>,
  queue: {} as Record<number, string | null>,
  mergeQueue: false,
  remote: null as string | null,
  nextId: 1000,
  threads: {},
  replies: {},
  resolved: {},
  timeline: {},
  deleted: [] as string[],
});

/** Puts the fake first on the PATH the world's login shell builds, as a user's profile would. */
export function installFakeGh(world: World): FakeGh {
  const dir = path.join(world.home, '.local', 'bin');
  fs.mkdirSync(dir, { recursive: true });
  const statePath = path.join(dir, 'state.json');
  fs.writeFileSync(statePath, JSON.stringify(initialState()));
  fs.writeFileSync(path.join(dir, 'gh'), `#!${process.execPath}\n${script}`, { mode: 0o755 });
  const rc = 'export PATH="$HOME/.local/bin:$PATH"\n';
  for (const file of ['.zprofile', '.zshrc', '.bash_profile', '.bashrc'])
    fs.writeFileSync(path.join(world.home, file), rc);
  const edit = (change: (state: ReturnType<typeof initialState>) => void) => {
    const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    change(state);
    fs.writeFileSync(statePath, JSON.stringify(state));
  };
  const log = (name: string) =>
    fs.existsSync(path.join(dir, name))
      ? fs
          .readFileSync(path.join(dir, name), 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line))
      : [];
  return {
    dir,
    moveOnNextPage: (number) => edit((state) => (state.moveOnNextPage = number)),
    restoreOrder: () => edit((state) => state.pulls.sort((a: number, b: number) => a - b)),
    calls: () => log('calls.log'),
    writes: () => log('writes.log'),
    setPull: (number, fields) => edit((state) => (state.overrides[number] = { ...state.overrides[number], ...fields })),
    setQueue: (number, place) => edit((state) => (state.queue[number] = place)),
    setRemote: (bareRepo) => edit((state) => (state.remote = bareRepo)),
  };
}
