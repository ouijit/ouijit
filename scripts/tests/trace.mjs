/**
 * Runs before every test file when the runner is recording, ahead of the setup
 * files, and leaves in the file's `meta.trace` everything of this repo it used:
 * modules loaded, functions entered, paths looked at, commands run.
 */

import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { afterAll } from 'vitest';

const { noteUse } = createRequire(import.meta.url)('./noteUse.cjs');
const root = path.resolve(import.meta.dirname, '..', '..');
const USES = path.join(root, 'node_modules', '.cache', 'tests', 'uses');
const NOTED = Symbol.for('ouijit.tests.noted');
const { mkdirSync, readFileSync, rmSync } = fs;

function start() {
  const state = { paths: new Set(), commands: new Set(), children: path.join(USES, String(process.pid)) };
  noteUse(root, {
    path: (name, kind) => state.paths.add(`${kind}\t${name}`),
    command: (text) => state.commands.add(text),
  });
  mkdirSync(USES, { recursive: true });
  process.env.TEST_FILE_USES = state.children;
  return state;
}

const state = (process[NOTED] ??= start());
state.paths.clear();
state.commands.clear();
rmSync(state.children, { force: true });
globalThis.__entered = {};

/** What the processes this file started noted: `{ ran, entered: { module: [body] } }`. */
function children() {
  const noted = { ran: [], entered: {} };
  for (const file of [state.children, path.join(USES, 'anyone')]) {
    let lines;
    try {
      lines = readFileSync(file, 'utf8').split('\n');
    } catch {
      continue;
    }
    for (const line of lines) {
      const [kind, name, body] = line.split('\t');
      if (kind === 'ran') noted.ran.push(name);
      else if (kind === 'entered') (noted.entered[name] ??= []).push(Number(body));
      else if (kind === 'command') state.commands.add(JSON.parse(name));
      else if (kind) state.paths.add(line);
    }
  }
  return noted;
}

afterAll(({}, file) => {
  // Even those not evaluated now: `vi.resetModules()` leaves a module here as though it never had been.
  const modules = [...globalThis.__vitest_worker__.evaluatedModules.idToModuleMap.keys()];
  const started = children();
  file.meta.trace = {
    started,
    modules,
    paths: [...state.paths].map((noted) => noted.split('\t').reverse()),
    commands: [...state.commands],
    entered: Object.fromEntries(
      Object.entries(globalThis.__entered).map(([name, hits]) => [
        name,
        { of: hits.length, bodies: Array.from(hits, (hit, i) => (hit ? i : -1)).filter((i) => i >= 0) },
      ]),
    ),
  };
});
