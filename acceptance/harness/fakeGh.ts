import * as fs from 'node:fs';
import * as path from 'node:path';
import type { World } from './ouid';

/**
 * A `gh` that answers GraphQL from a fixture the way GitHub does: each document
 * is parsed and only the fields it selects come back, aliases, `@include` and
 * inline fragments honoured, so a server asking for less than it reads breaks
 * here as it would against GitHub. The fixture is a JSON file the test edits
 * between calls; `pulls` and `issues` are in last-updated order.
 */
const GH = `#!__NODE__
const fs = require('fs');
const FIXTURE = __FIXTURE__;
const args = process.argv.slice(2);
fs.appendFileSync(FIXTURE + '.calls', JSON.stringify(args) + '\\n');
if (args[0] === '--version') { console.log('gh version 2.85.0 (2026-01-01)'); process.exit(0); }
if (args[0] === 'auth' && args[1] === 'status') process.exit(0);
if (args[0] !== 'api' || args[1] !== 'graphql') { console.error('fake gh: unsupported ' + args.join(' ')); process.exit(1); }

const vars = {};
let source = '';
for (let i = 2; i < args.length; i += 2) {
  const eq = args[i + 1].indexOf('=');
  const key = args[i + 1].slice(0, eq), raw = args[i + 1].slice(eq + 1);
  if (key === 'query') source = raw;
  else vars[key] = args[i] === '-F' ? (raw === 'true' ? true : raw === 'false' ? false : /^-?\\d+$/.test(raw) ? Number(raw) : raw) : raw;
}

const tokens = source.replace(/#[^\\n]*/g, '').match(/\\.\\.\\.|"(?:[^"\\\\]|\\\\.)*"|[A-Za-z_][A-Za-z0-9_]*|-?\\d+|[{}()\\[\\]:@$!,=]/g);
let at = 0;
const peek = () => tokens[at];
const take = (want) => { const t = tokens[at++]; if (want && t !== want) throw new Error('expected ' + want + ' got ' + t); return t; };
function value() {
  const t = take();
  if (t === '$') return vars[take()];
  if (t === '[') { const out = []; while (peek() !== ']') { out.push(value()); if (peek() === ',') take(); } take(']'); return out; }
  if (t === '{') { const out = {}; while (peek() !== '}') { const k = take(); take(':'); out[k] = value(); if (peek() === ',') take(); } take('}'); return out; }
  if (t[0] === '"') return JSON.parse(t);
  if (/^-?\\d+$/.test(t)) return Number(t);
  return t === 'true' ? true : t === 'false' ? false : t === 'null' ? null : t;
}
function argsOf() {
  const out = {};
  if (peek() !== '(') return out;
  take('(');
  while (peek() !== ')') { const k = take(); take(':'); out[k] = value(); if (peek() === ',') take(); }
  take(')');
  return out;
}
function selections() {
  take('{');
  const out = [];
  while (peek() !== '}') {
    if (peek() === '...') { take(); take('on'); const type = take(); out.push({ type, selections: selections() }); continue; }
    let name = take(), alias = name;
    if (peek() === ':') { take(); name = take(); }
    const fieldArgs = argsOf();
    let included = true;
    while (peek() === '@') { take(); const d = take(); const a = argsOf(); if (d === 'include') included = !!a.if; if (d === 'skip') included = !a.if; }
    out.push({ alias, name, args: fieldArgs, included, selections: peek() === '{' ? selections() : null });
  }
  take('}');
  return out;
}
while (peek() !== '{') { if (peek() === '(') { let depth = 0; do { const t = take(); if (t === '(') depth++; if (t === ')') depth--; } while (depth > 0); } else take(); }
const document = selections();

function project(sel, node) {
  if (node == null) return null;
  if (Array.isArray(node)) return node.map((n) => project(sel, n));
  const out = {};
  for (const s of sel) {
    if (s.type) { if (!node.__typename || node.__typename === s.type) Object.assign(out, project(s.selections, node)); continue; }
    if (!s.included) continue;
    let v = node[s.name];
    if (typeof v === 'function') v = v(s.args);
    if (v === undefined) throw new Error('fake gh: no field ' + s.name);
    out[s.alias] = s.selections ? project(s.selections, v) : v;
  }
  return out;
}

const fixture = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
function connection(rows, a, extra) {
  if (a.after && fixture.updatedMidRead != null) {
    const touched = rows.findIndex((r) => r.number === fixture.updatedMidRead);
    if (touched >= 0) { rows.unshift(...rows.splice(touched, 1)); fixture.updatedMidRead = null; fs.writeFileSync(FIXTURE, JSON.stringify(fixture)); }
  }
  if (a.first > 100) throw new Error('first must be at most 100');
  const matching = rows.filter((r) => !a.states || a.states.includes(r.state));
  const start = a.after ? Number(a.after) : 0;
  return { totalCount: matching.length, nodes: matching.slice(start, start + a.first),
    pageInfo: { hasNextPage: start + a.first < matching.length, endCursor: String(start + a.first) } };
}
const repository = {
  defaultBranchRef: { name: 'main' },
  pullRequests: (a) => connection(fixture.pulls, a),
  issues: (a) => connection(fixture.issues, a),
  issue: (a) => fixture.issues.find((i) => i.number === a.number) || null,
  pullRequest: (a) => fixture.pulls.find((p) => p.number === a.number) || null,
};
const root = {
  viewer: fixture.viewer,
  repository: (a) => (a.owner === fixture.owner && a.name === fixture.repo ? repository : null),
  search: () => ({ nodes: [], pageInfo: { hasNextPage: false, endCursor: null } }),
  __type: () => ({ fields: [], enumValues: [] }),
};
try {
  console.log(JSON.stringify({ data: project(document, root) }));
} catch (error) {
  console.error(String(error.message));
  process.exit(1);
}
`;

export interface FakeGh {
  /** The fixture, read fresh. */
  read(): Fixture;
  write(fixture: Fixture): void;
  /** Every argv the server ran gh with, in order. */
  calls(): string[][];
}

export interface Fixture {
  owner: string;
  repo: string;
  viewer: { login: string; avatarUrl: string };
  pulls: Array<Record<string, unknown> & { number: number; state: string }>;
  issues: Array<Record<string, unknown> & { number: number; state: string }>;
  /** A row the next paged read moves to the front, as an update mid-read does. */
  updatedMidRead: number | null;
}

/**
 * Puts the fake first on the PATH the server sees: in its own environment, and
 * in what its login shell builds, which is where a server started by launchd
 * finds the user's tools.
 */
export function fakeGh(world: World, fixture: Fixture): { gh: FakeGh; env: Record<string, string> } {
  const bin = path.join(world.root, 'fake-gh-bin');
  fs.mkdirSync(bin, { recursive: true });
  const file = path.join(world.root, 'gh-fixture.json');
  fs.writeFileSync(file, JSON.stringify(fixture));
  fs.writeFileSync(
    path.join(bin, 'gh'),
    GH.replace('__NODE__', process.execPath).replace('__FIXTURE__', JSON.stringify(file)),
    { mode: 0o755 },
  );
  const rc = `export PATH="${bin}:$PATH"\n`;
  for (const name of ['.zshrc', '.bash_profile', '.bashrc']) fs.writeFileSync(path.join(world.home, name), rc);
  const gh: FakeGh = {
    read: () => JSON.parse(fs.readFileSync(file, 'utf8')) as Fixture,
    write: (next) => fs.writeFileSync(file, JSON.stringify(next)),
    calls: () =>
      fs.existsSync(`${file}.calls`)
        ? fs
            .readFileSync(`${file}.calls`, 'utf8')
            .trim()
            .split('\n')
            .map((line) => JSON.parse(line) as string[])
        : [],
  };
  return { gh, env: { PATH: `${bin}:${process.env.PATH ?? ''}`, ZDOTDIR: world.home } };
}
