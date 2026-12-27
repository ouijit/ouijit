/**
 * Which e2e tests an edit can affect. Each pass is kept with what it ran on: the
 * built app, and the parts of its code that never ran. A test whose app differs
 * only inside those parts would run exactly as it did, so its pass still holds.
 * Anything that cannot be told apart this way counts as affecting the test.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const BUILT = path.join(ROOT, '.vite-e2e');
const PASSES = path.join(BUILT, 'passes');
const INDEX = path.join(PASSES, 'index.json');
const OUID = 'dist-ouid/ouid.cjs';
const OUTPUTS = ['.vite-e2e/build', '.vite-e2e/renderer', OUID, 'dist-ouid/holder.c', 'dist-cli/ouijit.js'];
const ASSETS = '.vite-e2e/renderer/main_window/assets/';

/** What a test runs on besides the built app. */
const SURROUNDINGS = [
  'e2e',
  'resources',
  'package.json',
  'package-lock.json',
  'patches',
  'scripts/download-nono.sh',
  'scripts/agents.mjs',
  'scripts/importLeaf.mjs',
  'src/agents/registry.ts',
  'scripts/build-holder.mjs',
  'scripts/build-ouid-payload.mjs',
  'src/ouid/cliExecutable.mjs',
  'src/ouid/nodeRuntime.json',
];
/** Results are written by the tests, and the rest is made by the scripts above. */
const LEFT_OUT = ['e2e/results/', 'resources/bin/', 'resources/share/'];

const sha = (content) => createHash('sha256').update(content).digest('hex');
const readJson = (file) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null);
const isTestFile = (file) => /^e2e\/[^/]+\.test\.ts$/.test(file);

export function listFiles(entry) {
  const absolute = path.join(ROOT, entry);
  if (!fs.existsSync(absolute)) return [];
  if (!fs.statSync(absolute).isDirectory()) return [entry];
  return fs
    .readdirSync(absolute, { recursive: true, withFileTypes: true })
    .filter((item) => item.isFile() && item.name !== '.DS_Store')
    .map((item) => path.relative(ROOT, path.join(item.parentPath, item.name)));
}

/** What the tests themselves import from the app's source, and what that imports. */
function importedByTests(files) {
  const found = new Set(files.filter((file) => file.startsWith('e2e/') && file.endsWith('.ts')));
  for (const file of found) {
    const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
    for (const [, specifier] of text.matchAll(/ from '(\.[^']+)'/g)) {
      const target = path.join(path.dirname(file), specifier);
      const source = [target, `${target}.ts`, `${target}/index.ts`].find((f) => /\.\w+$/.test(f) && listFiles(f)[0]);
      if (source) found.add(source);
    }
  }
  return [...found].filter((file) => file.startsWith('src/'));
}

const hashFiles = (files) =>
  sha(files.map((file) => `${file}\0${sha(fs.readFileSync(path.join(ROOT, file)))}\n`).join(''));

export function currentState() {
  const around = SURROUNDINGS.flatMap(listFiles).filter((file) => !LEFT_OUT.some((prefix) => file.startsWith(prefix)));
  const files = [...around, ...importedByTests(around)].sort();
  const shared = sha(
    [
      hashFiles(files.filter((file) => !isTestFile(file))),
      process.version,
      process.platform,
      process.env.OUIJIT_E2E_HEADFUL,
    ].join('\0'),
  );
  const outputs = {};
  for (const file of OUTPUTS.flatMap(listFiles)) {
    outputs[file] = sha(fs.readFileSync(path.join(ROOT, file)));
  }
  const context = (file) => sha(shared + hashFiles([file]));
  return { testFiles: files.filter(isTestFile), context, outputs };
}

/** The tests to run: whole files that are new or edited, and single tests with no pass that still holds. */
export function affected({ testFiles, context, outputs }) {
  const index = readJson(INDEX) ?? {};
  const whole = testFiles.filter((file) => index[file]?.context !== context(file));
  const known = testFiles.filter((file) => !whole.includes(file)).flatMap((file) => index[file].tests);
  const single = known.filter(({ id }) => {
    const pass = readJson(path.join(PASSES, `${id}.json`));
    return !pass || !stillHolds(pass, outputs);
  });
  return { whole, single, holding: known.length - single.length };
}

function stillHolds(pass, outputs) {
  if (!pass.launched) return true;
  const names = new Set([...Object.keys(pass.outputs), ...Object.keys(outputs)]);
  return [...names].every((name) => {
    if (pass.outputs[name] === outputs[name]) return true;
    if (!pass.recorded) return false;
    const idle = pass.idle[name];
    if (idle) return outputs[name] && changesOnly(idle, pass.outputs[name], outputs[name], name);
    // A chunk the page never loaded.
    return name.startsWith(ASSETS) && name.endsWith('.js');
  });
}

const changesOnly = (idle, before, after, name) =>
  editsBetween(before, after, name).every(
    ({ start, end, always }) => !always && idle.some(([from, to]) => from < start && end < to),
  );

const kept = (hash) => path.join(PASSES, 'outputs', hash);
const edits = new Map();

/** Where `before` was edited to become `after`, as offsets into it. */
function editsBetween(before, after, name) {
  const key = before + after;
  if (!edits.has(key)) edits.set(key, findEdits(before, path.join(ROOT, name)));
  return edits.get(key);
}

/** Code run as a page or the app goes away, after the last chance to record it. */
const RUNS_LAST = /beforeunload|pagehide|process\.(on|once)\("exit"/;

/** The comment the bundler puts above each module. */
const MODULE = /^\/\/ (src|node_modules|\\0).*$/gm;

function findEdits(before, afterFile) {
  const { status, stdout } = spawnSync(
    'git',
    ['diff', '--no-index', '--no-color', '--no-ext-diff', '-U0', '--text', kept(before), afterFile],
    { encoding: 'utf8', maxBuffer: 1 << 30 },
  );
  if (status !== 1) throw new Error(`git could not compare ${afterFile}`);
  const text = fs.readFileSync(kept(before), 'utf8');
  const lineStarts = [0];
  for (let at = text.indexOf('\n'); at !== -1; at = text.indexOf('\n', at + 1)) lineStarts.push(at + 1);
  const startOf = (line) => lineStarts[line - 1] ?? text.length;
  const modules = [0, ...[...text.matchAll(MODULE)].map(({ index }) => index), text.length];
  return [...stdout.matchAll(/^@@ -(\d+)(?:,(\d+))? \+/gm)].map(([, first, count = '1']) => {
    // Lines only added are placed after line `first`.
    const line = Number(count) === 0 ? Number(first) + 1 : Number(first);
    const start = startOf(line);
    const next = modules.findIndex((at) => at > start);
    const module = text.slice(modules[next - 1], modules.at(next));
    return { start, end: startOf(line + Number(count)), always: RUNS_LAST.test(module) };
  });
}

export function rememberTests(file, context, tests) {
  const index = { ...readJson(INDEX), [file]: { context, tests } };
  fs.mkdirSync(PASSES, { recursive: true });
  fs.writeFileSync(INDEX, JSON.stringify(index));
}

export const forgetPass = (id) => fs.rmSync(path.join(PASSES, `${id}.json`), { force: true });

/** `processes` are the recordings of the app and ouid in the test, one list of entries for each time one ran. */
export function recordPass(id, processes, outputs) {
  const lost = processes.filter((entries) => !entries.some((entry) => entry.exited) || entries.some((e) => e.missed));
  const recorded = lost.every(([{ launched }]) => launched === path.basename(OUID));
  const idle = recorded ? neverRan(processes.flat().flatMap((entry) => entry.scripts ?? [])) : {};
  if (lost.length > 0) delete idle[OUID];
  fs.mkdirSync(path.join(PASSES, 'outputs'), { recursive: true });
  for (const name of Object.keys(idle)) {
    const copy = kept(outputs[name]);
    if (!fs.existsSync(copy)) fs.copyFileSync(path.join(ROOT, name), copy, fs.constants.COPYFILE_FICLONE);
  }
  const pass = { launched: processes.length > 0, recorded, outputs, idle };
  fs.writeFileSync(path.join(PASSES, `${id}.json`), JSON.stringify(pass));
}

function neverRan(scripts) {
  const ran = {};
  for (const { url, functions } of scripts) {
    const name = path.relative(
      fs.realpathSync(ROOT),
      fs.realpathSync(url.startsWith('file:') ? fileURLToPath(url) : url),
    );
    // Each function's ranges are nested, and follow the function around it.
    const ranges = functions.flatMap((entry) => entry.ranges);
    const now = new Uint8Array(ranges[0].endOffset);
    for (const { startOffset, endOffset, count } of ranges) now.fill(count ? 1 : 0, startOffset, endOffset);
    const before = ran[name];
    if (before) now.forEach((value, at) => value && (before[at] = 1));
    else ran[name] = now;
  }
  return Object.fromEntries(Object.entries(ran).map(([name, code]) => [name, gaps(code)]));
}

function gaps(code) {
  const found = [];
  for (let from = code.indexOf(0); from !== -1;) {
    const to = code.indexOf(1, from);
    found.push([from, to === -1 ? code.length : to]);
    from = to === -1 ? -1 : code.indexOf(0, to);
  }
  return found;
}

/** Drops the passes of tests that are gone, and kept outputs that no pass is on any more. */
export function prune(testFiles) {
  const index = Object.fromEntries(Object.entries(readJson(INDEX) ?? {}).filter(([file]) => testFiles.includes(file)));
  fs.mkdirSync(path.join(PASSES, 'outputs'), { recursive: true });
  fs.writeFileSync(INDEX, JSON.stringify(index));
  const tests = Object.values(index).flatMap((file) => file.tests.map(({ id }) => `${id}.json`));
  const used = new Set();
  for (const name of fs.readdirSync(PASSES).filter((file) => file.endsWith('.json') && file !== 'index.json')) {
    if (!tests.includes(name)) fs.rmSync(path.join(PASSES, name));
    else for (const hash of Object.values(readJson(path.join(PASSES, name)).outputs)) used.add(hash);
  }
  for (const hash of fs.readdirSync(path.join(PASSES, 'outputs'))) {
    if (!used.has(hash)) fs.rmSync(path.join(PASSES, 'outputs', hash));
  }
}
