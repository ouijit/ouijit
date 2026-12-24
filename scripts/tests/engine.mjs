/** Runs the tests a change could affect, and records what each one used when it passes. */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { transformWithOxc } from 'vite';
import { BaseSequencer, createVitest, MinimalReporter } from 'vitest/node';
import { Builds } from './builds.mjs';
import { CACHE, ROOT, Records, Tree, environmentKey, testFiles } from './records.mjs';
import { affects, unitsOf } from './units.mjs';
import { endWaiting, keepFew, sharedWorkers, singleWorkers } from './warmWorkers.mjs';

process.env.OUIJIT_TEST_TRACE = '1';

const USES = path.join(CACHE, 'uses');
const COMMANDS_THAT_READ_NOTHING_HERE = /^(xcrun|which) in /;
const moduleFile = (id) => {
  const at = id.indexOf(`${ROOT}/`);
  if (at === -1) return null;
  const file = id.slice(at + ROOT.length + 1).split('?')[0];
  return file.startsWith('node_modules/') ? null : file;
};

/** Longest first whatever its project, where vitest runs one project's files after another's. */
class LongestFirst extends BaseSequencer {
  async sort(specifications) {
    const lasted = (s) => this.ctx.cache.getTestSpecificationResult(s)?.duration ?? Infinity;
    return (await super.sort(specifications)).sort((a, b) => lasted(b) - lasted(a) || 0);
  }
}

export class Engine {
  static async create(output) {
    const engine = new Engine();
    engine.environment = environmentKey();
    engine.tree = new Tree();
    engine.units = new Map();
    engine.builds = new Builds();
    // Set on the created instance, since vitest treats a config whose pool is its own `vmForks` specially.
    engine.vitest = await createVitest(
      'test',
      {
        watch: false,
        run: true,
        reporters: [new MinimalReporter()],
        passWithNoTests: true,
        sequence: { sequencer: LongestFirst },
      },
      { logLevel: 'error' },
      { stdout: output, stderr: output },
    );
    for (const project of engine.vitest.projects) {
      const workers = project.config.pool === 'vmForks' ? sharedWorkers : singleWorkers;
      project.config.pool = workers.name;
      project.config.poolRunner = workers;
    }
    await engine.vitest.standalone();
    engine.served = new Map();
    return engine;
  }

  /** `unitsOf` for a module as it is now, by content; null where it cannot be split. */
  async unitsNow(file) {
    if (!/^(src|scripts)\/.*\.[cm]?[jt]sx?$/.test(file) || file.startsWith('src/__tests__/')) return null;
    const signature = this.tree.signature(file);
    const key = `${file} ${signature}`;
    if (!this.units.has(key)) {
      const full = path.join(ROOT, file);
      let units = null;
      try {
        units = unitsOf((await transformWithOxc(fs.readFileSync(full, 'utf8'), full)).code);
      } catch {
        // Not something the tests could have loaded either.
      }
      this.units.set(key, units);
    }
    return this.units.get(key);
  }

  /** What `Records` compares by: the tree now, and the units now of each module that has changed. */
  async now(records) {
    const units = new Map();
    for (const [file, contents] of records.modules) {
      if (!units.has(file) && this.tree.signature(file) !== contents) units.set(file, await this.unitsNow(file));
    }
    return [this.tree, (file) => units.get(file), affects];
  }

  async select(records, files) {
    const now = await this.now(records);
    return files
      .filter((file) => !records.valid(file, ...now))
      .map((file) => ({ file, reason: records.reason(file, ...now) }));
  }

  /** Has vite forget each file that is not what it last served. */
  async forgetChanged() {
    let external = false;
    const changed = new Set();
    const seen = new Map();
    for (const project of this.vitest.projects) {
      for (const environment of Object.values(project.vite.environments)) {
        const graph = environment.moduleGraph;
        for (const full of graph.fileToModulesMap.keys()) {
          const file = moduleFile(full);
          if (file === null) continue;
          const signature = this.tree.signature(file);
          seen.set(file, signature);
          const before = this.served.get(file);
          if (before === undefined || before === signature) continue;
          // Whatever imported a file that has gone resolved to it, and has to look again.
          if (signature === 'absent') for (const known of graph.fileToModulesMap.keys()) changed.add(known);
          else changed.add(full);
        }
      }
    }
    for (const [file, signature] of this.served) {
      if (!seen.has(file) && this.tree.signature(file) !== signature) external = true;
    }
    // Not the module graph's own invalidation, which leaves vitest's stored transform in use.
    for (const full of changed) this.vitest.invalidateFile(full);
    this.served = seen;
    if (external) await endWaiting();
  }

  /** `{ total, ran: [{ file, reason }], failed, unhandled, unrecorded: { file: why } }` */
  async run({ full = false, only = null } = {}) {
    this.tree.refresh();
    const records = new Records(this.environment);
    const everything = testFiles(this.tree);
    const files = only ? everything.filter((file) => only.some((part) => file.includes(part))) : everything;
    const selected = full ? files.map((file) => ({ file, reason: 'full run' })) : await this.select(records, files);
    if (!selected.length) return { total: files.length, ran: [], failed: 0, unhandled: 0 };

    await this.forgetChanged();
    const integration = selected.some(({ file }) => file.startsWith('src/__tests__/integration/'));
    if (integration) await this.builds.refresh(this.tree);
    fs.rmSync(USES, { recursive: true, force: true });
    const wanted = new Set(selected.map(({ file }) => file));
    this.vitest.clearSpecificationsCache();
    const known = await this.vitest.globTestSpecifications();
    if (known.length !== everything.length) {
      throw new Error(`vitest finds ${known.length} test files where testFiles() finds ${everything.length}`);
    }
    const specifications = known.filter((s) => wanted.has(path.relative(ROOT, s.moduleId)));
    const { testModules, unhandledErrors } = await this.vitest.runTestSpecifications(specifications, full);
    keepFew();
    if (integration) {
      // The suite's own check comes only as vitest closes, which here is many runs later.
      const { endLeftHolders } = await this.vitest.import('/src/__tests__/holderLeaks.ts');
      await endLeftHolders(process.env.TMPDIR).catch((error) => {
        this.vitest.logger.error(error.message);
        unhandledErrors.push(error);
      });
    }

    const before = new Map(this.tree.now);
    this.tree.refresh();
    records.refresh();
    const now = await this.now(records);
    const outcomes = {
      total: files.length,
      ran: selected,
      failed: 0,
      failures: [],
      unhandled: unhandledErrors.length,
      unrecorded: {},
    };
    for (const module of testModules) {
      const file = path.relative(ROOT, module.moduleId);
      if (!wanted.has(file)) continue;
      const trace = module.state() === 'skipped' ? this.unrun(module) : module.meta().trace;
      if (!module.ok()) {
        outcomes.failed++;
        outcomes.failures.push(file);
      }
      if (!module.ok() || !trace || unhandledErrors.length) {
        records.failed(file, ...now);
        continue;
      }
      const { record, why } = await this.record(records, file, trace, before);
      if (record) records.passed(file, record);
      else outcomes.unrecorded[file] = why;
    }
    records.save();
    this.tree.save();
    for (const project of this.vitest.projects) {
      for (const environment of Object.values(project.vite.environments)) {
        for (const full of environment.moduleGraph.fileToModulesMap.keys()) {
          const file = moduleFile(full);
          if (file !== null && !this.served.has(file)) this.served.set(file, this.tree.signature(file));
        }
      }
    }
    return outcomes;
  }

  /** As a trace, for a file that skips every test and so never reaches the end of one. */
  unrun(module) {
    const graph = module.project.vite.environments[module.viteEnvironment?.name ?? 'ssr'].moduleGraph;
    const modules = new Set();
    const visit = (node) => {
      if (!node || modules.has(node.id)) return;
      modules.add(node.id);
      node.importedModules.forEach(visit);
    };
    visit(graph.getModuleById(module.moduleId));
    return { modules: [...modules], paths: [], commands: [], entered: {}, started: { ran: [], entered: {} } };
  }

  /** What `file` used, as a `record`, or `why` that cannot be said and it has to run again. */
  async record(records, file, trace, before) {
    // Anything saved while the tests ran may have been read either way.
    const settled = (name, kind = 'file') => {
      const earlier = before.get(kind === 'list' ? `${name}/` : name);
      return earlier === undefined || earlier === this.tree.signature(name, kind);
    };
    const modules = new Map();
    const loaded = new Set([file]);
    for (const id of trace.modules) loaded.add(moduleFile(id));
    loaded.delete(null);
    for (const name of loaded) {
      if (!settled(name)) return { why: `${name} changed meanwhile` };
      const units = await this.unitsNow(name);
      const noted = trace.entered[name] ?? { of: units?.bodies.length, bodies: [] };
      // The numbers mean the same functions only while the code that ran split as this did.
      const entered = units?.bodies.length === noted.of ? noted.bodies : null;
      const index = records.moduleIndex(name, this.tree.signature(name), this.tree.shadows(name), units);
      modules.set(name, [index, entered]);
    }
    if (trace.started.ran.some((script) => script.endsWith('ouid.cjs'))) {
      for (const name of this.builds.ouid) {
        if (!settled(name)) return { why: `${name} changed meanwhile` };
        const units = await this.unitsNow(name);
        const index = records.moduleIndex(name, this.tree.signature(name), this.tree.shadows(name), units);
        const here = modules.get(name);
        const entered =
          units && [...new Set([...(here?.[1] ?? []), ...(trace.started.entered[name] ?? [])])].sort((a, b) => a - b);
        if (!here) modules.set(name, [index, entered]);
        else if (here[1]) here[1] = entered;
      }
    }
    const reads = new Map();
    const read = (name, kind) => {
      const sources = this.builds.sourcesOf(name);
      if (sources) for (const source of sources) reads.set(`file ${source}`, [source, 'file']);
      else if (kind !== 'tree') reads.set(`${kind} ${name}`, [name, kind]);
      else if (this.tree.signature(name) !== 'directory') read(name, 'file');
      else {
        read(name, 'list');
        for (const inside of this.tree.names(name)) read(`${name}/${inside}`, 'tree');
      }
    };
    for (const [name, kind] of trace.paths) read(name, kind);
    for (const command of trace.commands) {
      if (COMMANDS_THAT_READ_NOTHING_HERE.test(command)) continue;
      for (const name of this.namedBy(command)) {
        if (this.tree.signature(name) === 'absent') {
          // The start of the names of some files, as cassettes are given.
          const { dir, base } = path.parse(name);
          read(dir, 'list');
          for (const other of this.tree.names(dir)) if (other.startsWith(base)) read(`${dir}/${other}`, 'file');
        } else if (!this.readsNoMore(name, trace.started.ran)) return { why: `it ran ${command}` };
        read(name, 'file');
      }
    }
    const list = [];
    for (const [name, kind] of reads.values()) {
      if (modules.has(name)) {
        // Used whole as well as loaded, as what the `ouijit` command is made from is.
        if (kind === 'file') modules.get(name)[1] = null;
        continue;
      }
      if (!settled(name, kind)) return { why: `${name} changed meanwhile` };
      list.push([name, kind, this.tree.signature(name, kind)]);
    }
    return { record: { modules: [...modules.values()], reads: list } };
  }

  /** The paths of the repo in a command, or `['']` where it stands in it. */
  namedBy(command) {
    if (/^\S+ in \//.test(command)) return [''];
    const names = command.split(`${ROOT}/`).slice(1);
    return names.map((rest) => /^[^\s"':;,]*/.exec(rest)[0]).filter((name) => !name.startsWith('node_modules/'));
  }

  // A script can go on to read whatever it likes, unless it noted that itself; a binary of ours is read only by whoever runs it.
  readsNoMore(name, ran) {
    if (name === 'dist-cli/ouijit.js' || ran.includes(name)) return true;
    const full = path.join(ROOT, name);
    if (!fs.statSync(full, { throwIfNoEntry: false })?.isFile()) return false;
    const start = Buffer.alloc(2);
    const descriptor = fs.openSync(full, 'r');
    fs.readSync(descriptor, start, 0, 2, 0);
    fs.closeSync(descriptor);
    return start.toString() !== '#!' && !/\.[cm]?[jt]sx?$/.test(name);
  }

  async close() {
    await endWaiting({ forGood: true });
    await this.vitest.close();
  }
}
