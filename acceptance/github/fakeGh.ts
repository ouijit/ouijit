import * as fs from 'node:fs';
import * as path from 'node:path';
import type { World } from '../harness/ouid';

/**
 * A `gh` that answers as GitHub does for one repository, acme/app, signed in
 * as `me`: 120 pull requests and 45 issues, paged as GraphQL connections page
 * them, and `gh pr list --json` returning only the fields asked for. It goes
 * first on the PATH the world's login shell gives the server.
 *
 * The rows' order lives in `state.json` beside it, since every call is a new
 * process: `moveOnNextPage` puts a row at the front when the next page is read,
 * as a row updated mid-read jumps ahead of the cursor.
 */
export interface FakeGh {
  dir: string;
  moveOnNextPage(number: number): void;
  restoreOrder(): void;
  calls(): string[][];
}

const script = String.raw`
const fs = require('node:fs');
const path = require('node:path');
const dir = __dirname;
const statePath = path.join(dir, 'state.json');
const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
const save = () => fs.writeFileSync(statePath, JSON.stringify(state));
const args = process.argv.slice(2);
fs.appendFileSync(path.join(dir, 'calls.log'), JSON.stringify(args) + '\n');
const out = (value) => process.stdout.write(JSON.stringify(value) + '\n');
const fail = (message) => {
  process.stderr.write(message + '\n');
  process.exit(1);
};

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
  if (query.includes('pullRequest(number: $number)')) {
    const n = Number(vars.number);
    if (n < 1 || n > 120) return { viewer: actor('me'), repository: { pullRequest: null } };
    return {
      viewer: actor('me'),
      repository: {
        pullRequest: {
          ...pull(n),
          body: 'Fixes the login.',
          headRefOid: 'h'.repeat(40),
          baseRefOid: 'b'.repeat(40),
          mergeable: 'MERGEABLE',
          mergeStateStatus: 'BLOCKED',
          viewerCanUpdate: true,
          viewerCanMergeAsAdmin: false,
          reviewThreads: {
            nodes: [
              {
                id: 't1', isResolved: false, isOutdated: false, path: 'auth.ts', line: 2, originalLine: 2, diffSide: 'RIGHT',
                comments: { nodes: [{ id: 'rc1', databaseId: 11, body: 'Why?', createdAt: stamp, url: 'https://github.com/acme/app/pull/' + n + '#rc1', line: 2, originalLine: 2, viewerCanDelete: true, author: actor('someone') }] },
              },
            ],
          },
          timelineItems: {
            nodes: [
              { __typename: 'PullRequestReview', id: 'r1', body: '', state: 'COMMENTED', createdAt: stamp, url: 'x', author: actor('someone') },
              { __typename: 'PullRequestReview', id: 'r2', body: '', state: 'APPROVED', createdAt: stamp, url: 'https://github.com/acme/app/pull/' + n + '#r2', author: actor('someone') },
            ],
          },
          commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS', contexts: { nodes: [{ __typename: 'CheckRun', name: 'test', conclusion: 'SUCCESS', status: 'COMPLETED', detailsUrl: 'https://ci/1' }, { __typename: 'StatusContext', context: 'lint', state: 'SUCCESS', targetUrl: null }] } } } }] },
        },
      },
    };
  }
  if (query.includes('pullRequests(')) {
    const connection = page(state.pulls, pullState, pull, query, vars);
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

if (args[0] === 'api' && args[1] === 'graphql') {
  out({ data: graphql() });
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
  return {
    dir,
    moveOnNextPage: (number) => edit((state) => (state.moveOnNextPage = number)),
    restoreOrder: () => edit((state) => state.pulls.sort((a: number, b: number) => a - b)),
    calls: () =>
      fs.existsSync(path.join(dir, 'calls.log'))
        ? fs
            .readFileSync(path.join(dir, 'calls.log'), 'utf8')
            .split('\n')
            .filter(Boolean)
            .map((line) => JSON.parse(line))
        : [],
  };
}
