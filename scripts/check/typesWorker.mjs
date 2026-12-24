/**
 * Holds the project type-checked, in a worker thread, so an edit costs only the
 * files it can affect. `{ load }` checks everything; `{ changed, importers }`
 * answers `{ full: true }` when only checking everything would be sound.
 */
import * as path from 'node:path';
import { parentPort } from 'node:worker_threads';
import { API, formatDiagnostics } from 'typescript-7/sync';
import { ROOT } from './files.mjs';

const TSCONFIG = path.join(ROOT, 'tsconfig.json');
/** Past this many files, checking them here costs more than tsc does for all of them. */
const MAX_AFFECTED = 100;

const api = new API({ cwd: ROOT });
let snapshot = null;
let program = null;
/** What each file gets wrong. As in tsc, types are not reported while anything fails to parse. */
let unparsed = new Map();
let failing = new Map();
/** Asking for these checks every file. An edit that could alter them is one `isGlobal` sends to a full check. */
let missingGlobals = '';

function advance(fileNotifications) {
  const next = snapshot
    ? snapshot.update({ fileNotifications, ensurePrograms: true })
    : api.createSnapshot({ openProjects: [TSCONFIG], ensurePrograms: true });
  const previous = snapshot;
  snapshot = next;
  program = next.getConfiguredProject(TSCONFIG).program;
  return previous;
}

const full = (file) => path.join(ROOT, file);
const text = (diagnostics) => (diagnostics.length ? formatDiagnostics(diagnostics, program) : '');

/** A file whose declarations reach files that do not import it. */
function isGlobal(inProgram, file) {
  const source = inProgram.getSourceFile(full(file));
  return (
    !source?.externalModuleIndicator || source.moduleAugmentations.length > 0 || /\bdeclare global\b/.test(source.text)
  );
}

/** What each file's importers see of it, or null for one that cannot be written down. */
function shapesIn(inProgram) {
  const shapes = new Map();
  return (file) => {
    if (!shapes.has(file)) {
      const { diagnostics, outputFiles } = inProgram.getDeclarationEmit([full(file)]);
      shapes.set(file, diagnostics.length || outputFiles.size !== 1 ? null : [...outputFiles.values()][0].text);
    }
    return shapes.get(file);
  };
}

function note(errors, diagnostics) {
  for (const diagnostic of diagnostics) {
    const file = path.relative(ROOT, diagnostic.fileName ?? '');
    errors.set(file, (errors.get(file) ?? '') + text([diagnostic]));
  }
}

function check(files) {
  for (const errors of [unparsed, failing]) for (const file of files) errors.delete(file);
  note(unparsed, program.getSyntacticDiagnostics(files.map(full)));
  note(failing, program.getSemanticDiagnostics(files.map(full)));
}

const output = () =>
  text([...program.getConfigFileParsingDiagnostics(), ...program.getProgramDiagnostics()]) +
  (unparsed.size > 0 ? [...unparsed.values()].join('') : missingGlobals + [...failing.values()].join(''));

function load({ changed = [], created = [], deleted = [] }) {
  advance({ changed: changed.map(full), created: created.map(full), deleted: deleted.map(full) })?.dispose();
  unparsed = new Map();
  failing = new Map();
  note(unparsed, program.getSyntacticDiagnostics());
  note(failing, program.getSemanticDiagnostics());
  missingGlobals = text(program.getGlobalDiagnostics());
  return { output: output() };
}

const stem = (file) => {
  const name = path.posix.basename(file).replace(/\..*$/, '');
  return name === 'index' ? path.posix.basename(path.posix.dirname(file)) : name;
};

/** Whether a declaration file names a module that one of `files` could be. */
function mentions(declarations, stems) {
  for (const [, name] of declarations.matchAll(/(?:from |import\()["']([^"']+)["']/g)) {
    if (name.startsWith('.') && (stems.has(stem(name)) || /(^|\/)\.{1,2}$/.test(name))) return true;
  }
  return false;
}

/**
 * The files an edit can give an error to, or null for all of them. As in tsc's
 * incremental builds, it spreads from a file to its importers only while the
 * declarations of each change, or name one that did.
 */
function affectedBy(changed, importers, before, now) {
  const affected = new Set(changed);
  const spreading = new Set();
  const stems = new Set();
  const queue = [...changed];
  for (const file of queue) {
    if (spreading.has(file)) continue;
    const shape = now(file);
    if (shape !== null && shape === before(file) && !mentions(shape, stems)) continue;
    spreading.add(file);
    stems.add(stem(file));
    for (const importer of importers[file] ?? []) {
      if (!program.getSourceFile(full(importer))) continue;
      affected.add(importer);
      queue.push(importer);
    }
    if (affected.size > MAX_AFFECTED) return null;
  }
  return [...affected];
}

function update({ changed, importers }) {
  const edited = changed.filter((file) => program.getSourceFile(full(file)));
  if (edited.length === 0) return { output: output(), affected: 0 };
  const before = program;
  const superseded = advance({ changed: edited.map(full) });
  try {
    if (edited.some((file) => isGlobal(before, file) || isGlobal(program, file))) return { full: true };
    const names = new Set(before.getSourceFileNames());
    const now = program.getSourceFileNames();
    if (now.length !== names.size || now.some((name) => !names.has(name))) return { full: true };
    const affected = affectedBy(edited, importers, shapesIn(before), shapesIn(program));
    if (!affected) return { full: true };
    check(affected);
    return { output: output(), affected: affected.length };
  } finally {
    superseded.dispose();
  }
}

parentPort.on('message', (request) => {
  try {
    parentPort.postMessage(request.load ? load(request.load) : update(request));
  } catch (error) {
    parentPort.postMessage({ error: String(error?.stack ?? error) });
  }
});
