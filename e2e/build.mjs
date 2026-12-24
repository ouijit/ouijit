/**
 * Builds the app, ouid and the CLI for E2E tests.
 *
 * Replicates the production-mode build that electron-forge's Vite plugin
 * performs, so the app loads from files (no dev server / no port conflicts).
 */
import { build } from 'vite';
import { builtinModules } from 'node:module';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildHolder } from '../scripts/build-holder.mjs';
import { buildOuid } from '../scripts/build-ouid.mjs';
import { buildCliExecutable } from '../scripts/build-ouid-payload.mjs';

const external = [
  'electron',
  'electron/main',
  'electron/common',
  ...builtinModules.map((m) => [m, `node:${m}`]).flat(),
];

// Not `.vite`: electron-forge writes its dev build there on every `npm start`
// (which `npm run capture` runs), and fixtures.ts launches from this one.
const outRoot = '.vite-e2e';
const builtFrom = `${outRoot}/inputs.json`;
const outputs = [
  `${outRoot}/build/main.cjs`,
  `${outRoot}/build/preload.cjs`,
  `${outRoot}/renderer/main_window/index.html`,
  'dist-cli/ouijit.js',
  'resources/bin/ouijit',
  'resources/bin/ouijit-holder',
  // What the app installs on a machine it adds.
  'dist-ouid/ouid.cjs',
];

// So that editing a comment leaves the build, and every pass on it, as it was.
const comments = false;

/** Builds each part, and says which modules went into it if it can. */
const parts = {
  // ouid installs it from here as the `ouijit` every terminal and chat agent the e2e app opens runs.
  cli: async () => {
    buildHolder('resources/bin/ouijit-holder');
    await buildCliExecutable('resources/bin');
    return null;
  },
  ouid: async () => (await buildOuid()).inputs,
  main: async () => {
    const main = await build({
      configFile: 'vite.main.config.mts',
      logLevel: 'warn',
      build: {
        outDir: `${outRoot}/build`,
        emptyOutDir: false,
        lib: {
          entry: 'src/main.ts',
          fileName: () => '[name].cjs',
          formats: ['cjs'],
        },
        rolldownOptions: {
          external: [...external, 'koffi', 'postject'],
          output: { comments },
        },
        minify: false,
        copyPublicDir: false,
      },
      define: {
        MAIN_WINDOW_VITE_DEV_SERVER_URL: 'undefined',
        MAIN_WINDOW_VITE_NAME: JSON.stringify('main_window'),
      },
      resolve: {
        conditions: ['node'],
        mainFields: ['module', 'jsnext:main', 'jsnext'],
      },
    });
    const preload = await build({
      configFile: 'vite.preload.config.mts',
      logLevel: 'warn',
      build: {
        outDir: `${outRoot}/build`,
        emptyOutDir: false,
        lib: {
          entry: 'src/preload.ts',
          fileName: () => '[name].cjs',
          formats: ['cjs'],
        },
        rolldownOptions: {
          external,
        },
        minify: false,
      },
    });
    return modulesOf([main, preload]);
  },
  renderer: async () => {
    const renderer = await build({
      configFile: 'vite.renderer.config.mts',
      logLevel: 'warn',
      root: '.',
      // Relative, as the window loads from a file.
      base: './',
      build: {
        outDir: `${outRoot}/renderer/main_window`,
        emptyOutDir: true,
        minify: false,
        reportCompressedSize: false,
        // The same names from one build to the next, for affected/passes.mjs to compare.
        rolldownOptions: {
          output: {
            comments,
            entryFileNames: 'assets/[name].js',
            chunkFileNames: 'assets/[name].js',
            assetFileNames: 'assets/[name][extname]',
          },
        },
      },
    });
    return modulesOf([renderer]);
  },
};

const modulesFile = (part) => `${outRoot}/${part}.modules.json`;

function modulesOf(results) {
  const chunks = results.flat().flatMap(({ output }) => output);
  const files = chunks.flatMap(({ moduleIds = [] }) => moduleIds.map((id) => path.relative('', id.split('?')[0])));
  return [...new Set(files)];
}

if (process.argv[2]) {
  const modules = await parts[process.argv[2]]();
  fs.writeFileSync(modulesFile(process.argv[2]), JSON.stringify(modules));
  process.exit(0);
}

const inputs = [
  'src',
  'index.html',
  'vite.main.config.mts',
  'vite.preload.config.mts',
  'vite.renderer.config.mts',
  'devServerPort.mts',
  'postcss.config.js',
  'tsconfig.json',
  'package.json',
  'package-lock.json',
  'patches',
  'e2e/build.mjs',
  'scripts/build-cli.mjs',
  'scripts/build-ouid.mjs',
  'scripts/build-ouid-payload.mjs',
  'scripts/build-holder.mjs',
  'scripts/writeWhole.mjs',
];

function listFiles(entry) {
  if (!fs.existsSync(entry)) return [];
  if (!fs.statSync(entry).isDirectory()) return [entry];
  return fs
    .readdirSync(entry, { recursive: true, withFileTypes: true })
    .filter((dirent) => dirent.isFile() && dirent.name !== '.DS_Store')
    .map((dirent) => path.join(dirent.parentPath, dirent.name));
}

const sha = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

const now = Object.fromEntries(inputs.flatMap(listFiles).map((file) => [file, sha(file)]));

function staleParts() {
  const all = Object.keys(parts);
  if (process.env.E2E_FORCE_BUILD === '1' || ![builtFrom, ...outputs].every((file) => fs.existsSync(file))) return all;
  const before = readJson(builtFrom);
  const changed = [...new Set([...Object.keys(before), ...Object.keys(now)])].filter((f) => before[f] !== now[f]);
  const modules = Object.fromEntries(all.map((part) => [part, readJson(modulesFile(part))]));
  // A file in no part's modules, as one a stylesheet imports or a config, may be in any of them.
  const unplaced = changed.some((file) => !all.some((part) => modules[part]?.includes(file)));
  return all.filter(
    (part) =>
      changed.length > 0 && (unplaced || !modules[part] || changed.some((file) => modules[part].includes(file))),
  );
}

const isLive = (pid) => {
  try {
    return process.kill(Number(pid), 0);
  } catch {
    return false;
  }
};

// One build at a time: another could still be writing the app after this one is done and tests launch it.
const lock = `${outRoot}/building`;
fs.mkdirSync(outRoot, { recursive: true });
for (;;) {
  try {
    fs.writeFileSync(lock, String(process.pid), { flag: 'wx' });
    break;
  } catch {
    const holder = fs.existsSync(lock) && fs.readFileSync(lock, 'utf8');
    if (holder && !isLive(holder)) fs.rmSync(lock, { force: true });
    else await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
process.on('exit', () => fs.rmSync(lock, { force: true }));

const stale = staleParts();
if (stale.length === 0) {
  console.log('E2E build up to date, skipping. Set E2E_FORCE_BUILD=1 to rebuild.');
  process.exit(0);
}

console.log(`Building the e2e app: ${stale.join(', ')}.`);
// Gone while building, which tests refuse to start without, so a build killed partway is redone too.
const setAside = `${outRoot}/inputs.before.json`;
if (fs.existsSync(builtFrom)) fs.renameSync(builtFrom, setAside);
const running = `${outRoot}/running`;
const runs = fs.existsSync(running) ? fs.readdirSync(running) : [];
for (const pid of runs) if (!isLive(pid)) fs.rmSync(`${running}/${pid}`, { force: true });
if (runs.some(isLive)) {
  if (fs.existsSync(setAside)) fs.renameSync(setAside, builtFrom);
  console.error('Tests are running from the e2e build, so it cannot change. Try again once they are done.');
  process.exit(1);
}

// Each in its own process, as the bundler's plugins keep one thread busy.
await Promise.all(
  stale.map(
    (part) =>
      new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [fileURLToPath(import.meta.url), part], { stdio: 'inherit' });
        child.once('error', reject);
        child.once('exit', (code) => (code === 0 ? resolve() : reject(new Error(`Building the ${part} failed`))));
      }),
  ),
);

fs.writeFileSync(builtFrom, JSON.stringify(now));
fs.rmSync(setAside, { force: true });
