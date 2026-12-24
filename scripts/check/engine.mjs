/**
 * Type-checks, lints, checks formatting and looks for import cycles under src,
 * doing again only what the files changed since the last run can have altered.
 */
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import * as url from 'node:url';
import { Worker } from 'node:worker_threads';
import getExePath from '../../node_modules/typescript-7/lib/getExePath.js';
import { CACHE, Config, hashOf, ROOT, Sources, unwritten } from './files.mjs';
import { cycles, graphOf, importersOf } from './imports.mjs';

const FILE_TOOLS = ['eslint', 'prettier'];
const LINTED = /\.tsx?$/;
/** Not linted, so what these import is not known here. */
const UNREAD = /\.[mc]?jsx?$/;
const FILES_PER_WORKER = 60;
/** For each of the two tools. Every one more spends seconds of processor time warming up. */
const MAX_WORKERS = Math.ceil(os.availableParallelism() / 4);

/** A worker thread that answers one message at a time. */
class Asked {
  #worker;
  #last = Promise.resolve();

  constructor(name, workerData) {
    this.#worker = new Worker(new URL(name, import.meta.url), { workerData });
    this.#worker.unref();
  }

  ask(message) {
    const answer = this.#last.then(() => this.#exchange(message));
    this.#last = answer.catch(() => {});
    return answer;
  }

  async #exchange(message) {
    const over = new AbortController();
    this.#worker.ref();
    this.#worker.postMessage(message);
    try {
      const reply = await Promise.race([
        once(this.#worker, 'message', { signal: over.signal }).then(([value]) => value),
        once(this.#worker, 'exit', { signal: over.signal }).then(() => ({ error: 'a check worker exited' })),
      ]);
      if (reply.error) throw new Error(reply.error);
      return reply;
    } finally {
      over.abort();
      this.#worker.unref();
    }
  }

  stop() {
    return this.#worker.terminate();
  }
}

export const exec = (file, args) =>
  new Promise((resolve) => {
    execFile(file, args, { cwd: ROOT, maxBuffer: 1 << 28 }, (error, stdout, stderr) =>
      resolve({ failed: error !== null, output: (stdout + stderr).trim() }),
    );
  });

/** Eight checkers are as fast as it gets. */
const CHECKERS = String(Math.min(8, os.availableParallelism()));
const tsc = () =>
  exec(getExePath({ fs, module: { createRequire }, path, url }), [
    '--noEmit',
    '--pretty',
    'false',
    '--checkers',
    CHECKERS,
  ]);

export const cruise = () =>
  exec(process.execPath, [
    'node_modules/dependency-cruiser/bin/dependency-cruiser.mjs',
    'src',
    '--config',
    '.dependency-cruiser.cjs',
  ]);

/** Without its extension, or its folder's name for an index file: what an import has to end in to name it. */
const stem = (file) => {
  const name = path.posix.basename(file).replace(/\..*$/, '');
  return name === 'index' ? path.posix.basename(path.posix.dirname(file)) : name;
};

export class Engine {
  #config = new Config();
  #sources;
  #resident;
  #workers = new Map();
  #types = null;
  /** The content the types worker last took in, by file; null while it is not up to date. */
  #typesKnow = null;
  /** The names of the files it was started with. */
  #typesNames = '';
  #state;
  key;

  /** `resident` keeps the tools loaded between runs; `remember` starts from the last run's results. */
  constructor({ resident, remember }) {
    this.#resident = resident;
    this.key = this.#config.key();
    this.#state = (remember && this.#read()) || { files: {}, types: null, eslint: {}, prettier: {} };
    this.#sources = new Sources(new Map(Object.entries(this.#state.files)));
  }

  /** Whether the configuration, the tools or this code have changed, so a new engine is needed. */
  outdated() {
    return this.#config.key() !== this.key;
  }

  #file = () => path.join(CACHE, 'state.json');

  #read() {
    try {
      const state = JSON.parse(fs.readFileSync(this.#file(), 'utf8'));
      return state.key === this.key ? state : null;
    } catch {
      return null;
    }
  }

  #write() {
    fs.mkdirSync(CACHE, { recursive: true });
    const partial = `${this.#file()}.${process.pid}`;
    fs.writeFileSync(partial, JSON.stringify({ key: this.key, ...this.#state }));
    fs.renameSync(partial, this.#file());
  }

  async run() {
    const started = performance.now();
    const files = this.#sources.scan();
    this.#forgetMoved(files);
    const graph = this.#graph(files);
    const took = {};
    const timed = async (name, work) => {
      const result = await work;
      took[name] = performance.now() - started;
      return result;
    };
    const [types, ...ran] = await Promise.all([
      timed('types', this.#checkTypes(files, graph)),
      ...FILE_TOOLS.map((tool) => timed(tool, this.#checkFiles(tool, files))),
    ]);
    const cruised = [...files.keys()].some((file) => UNREAD.test(file)) && (await cruise());
    const loops = cycles(this.#graph(files)).map((loop) => loop.join(' → '));
    const verdicts = (tool) => [...files.keys()].map((file) => this.#state[tool][file]).filter(Boolean);
    const sections = [
      { name: 'types', failed: types.failed, lines: types.output ? [types.output] : [] },
      ...FILE_TOOLS.map((tool) => ({
        name: tool,
        failed: verdicts(tool).some((verdict) => verdict.failed),
        lines: verdicts(tool).flatMap((verdict) => verdict.messages),
      })),
      cruised
        ? { name: 'cycles', failed: cruised.failed, lines: cruised.failed ? [cruised.output] : [] }
        : { name: 'cycles', failed: loops.length > 0, lines: loops },
    ];
    const changed = types.ran || ran.some((count) => count > 0);
    return {
      ok: !sections.some((section) => section.failed),
      output: [
        ...sections.flatMap(({ name, failed, lines }) => [
          `${failed ? '✗' : '✓'} ${name}${name in took ? ` ${took[name].toFixed(0)}ms` : ''}`,
          ...lines,
        ]),
        `${(performance.now() - started).toFixed(0)}ms`,
      ].join('\n'),
      /** To be called once the answer is out. */
      settle: async () => {
        // The type checks read the disk after the scan did, so a write in between leaves their answer without a name.
        if (types.ran && !unwritten(files, this.#sources.scan())) {
          this.#state.types = null;
          if (!this.#loading) this.#dropTypes();
        }
        if (changed) this.#write();
        if (this.#resident) await this.#warm(files);
      },
    };
  }

  #resolved = new WeakMap();
  #graph(files) {
    const imports = Object.entries(this.#state.eslint).map(([file, verdict]) => [file, verdict.imports]);
    return graphOf(imports, files, this.#resolved);
  }

  /** A file that came or went can change what another file's import resolves to, and so its lint. */
  #forgetMoved(files) {
    const known = new Set(Object.keys(this.#state.files));
    this.#state.files = Object.fromEntries(files);
    const moved = [...files.keys()].filter((file) => !known.has(file));
    for (const file of known) if (!files.has(file)) moved.push(file);
    if (moved.length === 0) return;
    this.#resolved = new WeakMap();
    const stems = new Set(moved.map(stem));
    for (const [file, { imports }] of Object.entries(this.#state.eslint)) {
      if (!files.has(file) || imports.some((name) => stems.has(stem(name)) || name.endsWith('.'))) {
        delete this.#state.eslint[file];
      }
    }
    for (const file of Object.keys(this.#state.prettier)) if (!files.has(file)) delete this.#state.prettier[file];
    // Its resolver remembers which files exist.
    void this.#workers.get('eslint')?.stop();
    this.#workers.delete('eslint');
    this.#typesKnow = null;
  }

  async #checkFiles(tool, files) {
    const verdicts = this.#state[tool];
    const todo = [...files]
      .filter(([file, { hash }]) => verdicts[file]?.hash !== hash && (tool !== 'eslint' || LINTED.test(file)))
      .map(([file]) => file);
    if (todo.length === 0) return 0;
    const count = Math.min(Math.ceil(todo.length / FILES_PER_WORKER), MAX_WORKERS);
    const workers = [this.#worker(tool)];
    while (workers.length < count) workers.push(new Asked('fileWorker.mjs', tool));
    const next = () => todo.splice(0, count > 1 ? 8 : todo.length);
    const total = todo.length;
    await Promise.all(
      workers.map(async (worker) => {
        for (let batch = next(); batch.length > 0; batch = next()) {
          for (const [file, verdict] of (await worker.ask(batch)).results) verdicts[file] = verdict;
        }
      }),
    );
    for (const worker of workers.slice(1)) void worker.stop();
    return total;
  }

  #worker(tool) {
    if (!this.#workers.has(tool)) this.#workers.set(tool, new Asked('fileWorker.mjs', tool));
    return this.#workers.get(tool);
  }

  async #checkTypes(files, graph) {
    const tree = hashOf([...files].map(([file, { hash }]) => `${file} ${hash}`).join('\n'));
    if (this.#state.types?.tree === tree) return { ...this.#state.types, ran: false };
    const answer = (await this.#affectedTypes(files, graph)) ?? (await tsc());
    this.#state.types = { tree, ...answer };
    return { ...answer, ran: true };
  }

  async #affectedTypes(files, graph) {
    // Sooner done than a full check, which would slow it down as well.
    await this.#loading?.catch(() => {});
    const known = this.#typesKnow;
    if (!known || [...files.keys()].some((file) => UNREAD.test(file))) return null;
    const changed = [...files].filter(([file, { hash }]) => known.get(file) !== hash).map(([file]) => file);
    this.#typesKnow = null;
    let reply;
    try {
      reply = await this.#types.ask({ changed, importers: importersOf(graph, changed) });
    } catch {
      this.#dropTypes();
      return null;
    }
    if (reply.full) return null;
    this.#typesKnow = new Map([...files].map(([file, { hash }]) => [file, hash]));
    return { failed: reply.output !== '', output: reply.output.trim() };
  }

  /** Has every tool loaded, and the types worker up to date with `files`, before the next run. */
  async #warm(files) {
    const sample = [...files.keys()].filter((file) => LINTED.test(file)).slice(0, 40);
    for (const tool of FILE_TOOLS)
      if (!this.#workers.has(tool))
        void this.#worker(tool)
          .ask(sample)
          .catch(() => {});
    if (this.#typesKnow) return;
    this.#loading ??= this.#load().finally(() => (this.#loading = null));
    await this.#loading;
  }

  #loading = null;
  /** Again if files were written meanwhile, as what was read has to be what was scanned. */
  async #load() {
    for (let tries = 0; tries < 3; tries++) {
      const files = this.#sources.scan();
      const names = [...files.keys()];
      if (names.join('\n') !== this.#typesNames) this.#dropTypes();
      const loaded = this.#types !== null;
      this.#types ??= new Asked('typesWorker.mjs');
      this.#typesNames = names.join('\n');
      await this.#types.ask({ load: loaded ? names : [] });
      if (unwritten(files, this.#sources.scan())) {
        this.#typesKnow = new Map([...files].map(([file, { hash }]) => [file, hash]));
        return;
      }
      this.#dropTypes();
    }
  }

  /** TypeScript 7 keeps a file for good if it is told of a change to it after it has gone. */
  #dropTypes() {
    void this.#types?.stop();
    this.#types = null;
    this.#typesNames = '';
    this.#typesKnow = null;
  }

  async stop() {
    await Promise.all([...this.#workers.values(), this.#types].map((worker) => worker?.stop()));
  }
}
