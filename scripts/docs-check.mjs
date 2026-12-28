#!/usr/bin/env node
/**
 * Checks that the mechanical claims in the README, the website docs and the
 * reference agents are given still match the code, so drift fails CI instead
 * of waiting for someone to notice:
 *
 *   1. Every local image the README and the docs pages reference exists on
 *      disk.
 *   2. Every screenshot the README and the site show is a scene `npm run
 *      capture` produces, in both a light and a dark variant, so a stale image
 *      is one command away from fresh.
 *   3. The README's "Agents", the harnesses page and llms.txt name every agent
 *      in src/agents/registry.ts.
 *   4. Every `ouijit` invocation in README, docs-page code fences and the
 *      agent CLI reference (src/hookServer.ts) is a real CLI command.
 *   5. Every CLI command is mentioned in the docs pages and in the agent
 *      reference, so a new command cannot ship undocumented; an agent will
 *      not use a command it was never told about.
 *
 * Usage: node scripts/docs-check.mjs
 */

import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { NAMED_AGENTS } from './agents.mjs';
import { importLeaf } from './importLeaf.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readme = fs.readFileSync(path.join(REPO_ROOT, 'README.md'), 'utf8');
const DOCS_DIR = 'website/src/pages/docs';
const docsPages = fs
  .readdirSync(path.join(REPO_ROOT, DOCS_DIR))
  .filter((f) => f.endsWith('.astro'))
  .sort()
  .map((f) => ({ name: `${DOCS_DIR}/${f}`, text: fs.readFileSync(path.join(REPO_ROOT, DOCS_DIR, f), 'utf8') }));

const CACHE = path.join(REPO_ROOT, 'node_modules', '.cache', 'docs-check');

/** Changes with the text of any of `inputs`, and with a file beside one that its import could name instead. */
function fingerprint(inputs) {
  const hash = createHash('sha256').update(process.version);
  for (const file of ['package.json', 'package-lock.json', 'tsconfig.json', 'scripts/docs-check.mjs', ...inputs]) {
    const full = path.join(REPO_ROOT, file);
    hash.update(`\0${file}\0`).update(fs.existsSync(full) ? fs.readFileSync(full) : '');
  }
  for (const folder of new Set(inputs.map((file) => path.dirname(file)))) {
    const full = path.join(REPO_ROOT, folder);
    hash.update(`\0${folder}\0`).update(fs.existsSync(full) ? fs.readdirSync(full).join('\0') : '');
  }
  return hash.digest('hex');
}

/** The CLI's commands, reused while the files they are bundled from have not changed. */
async function cliCommands() {
  const file = path.join(CACHE, 'commands.json');
  try {
    const { inputs, key, commands } = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (key === fingerprint(inputs)) return commands;
  } catch {
    // Nothing kept, or not in this form.
  }
  const started = Date.now();
  const { inputs, commands } = await loadCli();
  // One written since may not be what was bundled.
  const settled = inputs.every((input) => fs.statSync(path.join(REPO_ROOT, input)).mtimeMs < started);
  if (commands && settled) {
    fs.mkdirSync(CACHE, { recursive: true });
    fs.writeFileSync(`${file}.${process.pid}`, JSON.stringify({ inputs, key: fingerprint(inputs), commands }));
    fs.renameSync(`${file}.${process.pid}`, file);
  }
  return commands;
}

/** Each command's names, as its help lists them, and the commands under it. */
const treeOf = (command) =>
  command
    .createHelp()
    .visibleCommands(command)
    .filter((c) => c.name() !== 'help')
    .map((c) => ({ names: [c.name(), ...c.aliases()], commands: treeOf(c) }));

/**
 * The CLI parses its arguments as it loads, so it is loaded with that step
 * replaced by handing its commands over.
 */
async function loadCli() {
  const [{ Command }, { build }] = await Promise.all([import('commander'), import('esbuild')]);
  const outfile = path.join(CACHE, `cli-${process.pid}.mjs`);
  let commands = null;
  Command.prototype.parseAsync = async function () {
    commands = treeOf(this);
    return this;
  };
  try {
    const { metafile } = await build({
      entryPoints: [path.join(REPO_ROOT, 'src', 'cli', 'index.ts')],
      absWorkingDir: REPO_ROOT,
      outfile,
      bundle: true,
      metafile: true,
      platform: 'node',
      format: 'esm',
      external: ['commander'],
      logLevel: 'warning',
    });
    await import(pathToFileURL(outfile).href);
    return { inputs: Object.keys(metafile.inputs).filter((file) => !file.startsWith('node_modules/')), commands };
  } finally {
    fs.rmSync(outfile, { force: true });
  }
}

const failures = [];
const fail = (msg) => failures.push(msg);

// 1. Referenced local images exist. README paths are repo-relative; docs-page
//    paths are site-absolute and resolve under website/public.
const imageRefs = [
  ...[...readme.matchAll(/<(?:img|source)[^>]*(?:src|srcset)="([^"]+)"/g)].map((m) => [m[1], 'README']),
  ...[...readme.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)].map((m) => [m[1], 'README']),
  ...docsPages.flatMap((page) =>
    [...page.text.matchAll(/<img[^>]*src="(\/[^"]+)"/g)].map((m) => [`website/public${m[1]}`, page.name]),
  ),
]
  .filter(([src]) => !/^https?:/.test(src))
  // GitHub shows an image ending in #gh-light-mode-only or #gh-dark-mode-only in that theme alone.
  .map(([src, source]) => [src.replace(/#gh-(light|dark)-mode-only$/, ''), source]);

for (const [ref, source] of imageRefs) {
  if (!fs.existsSync(path.join(REPO_ROOT, ref))) fail(`${source} references missing file: ${ref}`);
}

// 2. Screenshots are ones the capture driver regenerates, in a light and a
//    dark variant (`<scene>-light.png`, `<scene>-dark.png`), except the theme
//    composite, which is one image of every theme.
const captureSource = fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'capture', 'run.mjs'), 'utf8');
const SCREENSHOT_DIR = 'website/public/assets/screenshots/';
const THEMES = ['light', 'dark'];
const sceneThemes = captureSource.match(/const SCENE_THEMES = \[([^\]]*)\]/)?.[1] ?? '';
for (const theme of THEMES) {
  if (!sceneThemes.includes(`'${theme}'`)) {
    fail(`scripts/capture/run.mjs does not capture every scene in ${theme} (SCENE_THEMES) — each needs both variants.`);
  }
}
const files = [...captureSource.matchAll(/file: '([^']+)'/g)].map((m) => m[1]);
const scenes = new Set(files.filter((f) => !f.endsWith('.png')));
const singles = new Set(files.filter((f) => f.endsWith('.png')));
const variantPath = (scene, theme) => `${SCREENSHOT_DIR}${scene}-${theme}.png`;
const requireVariants = (scene, source) => {
  if (!scenes.has(scene)) {
    fail(
      `${source} shows screenshot "${scene}", but scripts/capture/run.mjs has no scene producing it — ` +
        `add a scene or drop the image, so every screenshot stays regenerable via \`npm run capture\`.`,
    );
    return;
  }
  for (const theme of THEMES) {
    if (!fs.existsSync(path.join(REPO_ROOT, variantPath(scene, theme)))) {
      fail(
        `${source} shows screenshot "${scene}", but ${variantPath(scene, theme)} is missing — run \`npm run capture\`.`,
      );
    }
  }
};

for (const [ref, source] of imageRefs) {
  if (!ref.startsWith(SCREENSHOT_DIR)) continue;
  const file = ref.slice(SCREENSHOT_DIR.length);
  if (singles.has(file)) continue;
  const variant = file.match(/^(.+)-(light|dark)\.png$/);
  if (!variant) {
    fail(`${source} references ${ref}; use the scene's -light and -dark variants instead.`);
    continue;
  }
  const [, scene, theme] = variant;
  requireVariants(scene, source);
  const other = variantPath(scene, theme === 'light' ? 'dark' : 'light');
  if (source === 'README' && !imageRefs.some(([r, s]) => r === other && s === source)) {
    fail(`README shows ${ref} without ${other} — show each in its theme with #gh-light-mode-only and #gh-dark-mode-only.`);
  }
}

// The site draws screenshots through components/site/Screenshot.tsx, which
// takes a scene name and renders both variants.
const SITE_SRC = path.join(REPO_ROOT, 'website', 'src');
const siteFiles = fs
  .readdirSync(SITE_SRC, { recursive: true, withFileTypes: true })
  .filter((entry) => /\.(astro|tsx?)$/.test(entry.name))
  .map((entry) => path.join(entry.parentPath, entry.name))
  .map((file) => ({ name: path.relative(REPO_ROOT, file), text: fs.readFileSync(file, 'utf8') }));
for (const { name, text } of siteFiles) {
  for (const m of text.matchAll(/<(?:Screenshot\s+name|AlternativePage[\s\S]*?\bshot)="([^"]+)"/g))
    requireVariants(m[1], name);
  for (const m of text.matchAll(/\/assets\/screenshots\/([^"'`\s)]+)/g)) {
    const file = m[1];
    if (singles.has(file) || file.startsWith('${')) continue;
    // A URL outside the page, such as structured data, can only name one variant.
    const absolute = text.slice(Math.max(0, m.index - 30), m.index).includes('https://');
    const variant = file.match(/^(.+)-(light|dark)\.png$/);
    if (absolute && variant) requireVariants(variant[1], name);
    else
      fail(
        `${name} links /assets/screenshots/${file} directly; draw it with <Screenshot name="…"> so it follows the theme.`,
      );
  }
}

for (const file of fs.readdirSync(path.join(REPO_ROOT, SCREENSHOT_DIR))) {
  if (!fs.readFileSync(path.join(REPO_ROOT, SCREENSHOT_DIR, file)).includes('iCCP')) {
    fail(`${SCREENSHOT_DIR}${file} has no color profile, so browsers show its colors wrong — run \`npm run capture\`.`);
  }
  const variant = file.match(/^(.+)-(light|dark)\.png$/);
  if (!variant) continue;
  const other = variantPath(variant[1], variant[2] === 'light' ? 'dark' : 'light');
  if (!fs.existsSync(path.join(REPO_ROOT, other))) fail(`${SCREENSHOT_DIR}${file} has no ${other} — capture both.`);
}

// 3. The lists of supported agents name every one the app has.
const hookServer = fs.readFileSync(path.join(REPO_ROOT, 'src', 'hookServer.ts'), 'utf8');
const cliReference = hookServer.match(/export const CLI_REFERENCE = `([\s\S]*?)\n`;/)?.[1] ?? '';
if (!cliReference) fail('Could not extract CLI_REFERENCE from src/hookServer.ts — this check is not running.');
const harnessSection = readme.match(/## Agents\n([\s\S]*?)(?=\n## |$)/)?.[1] ?? '';

const llms = fs.readFileSync(path.join(REPO_ROOT, 'website', 'public', 'llms.txt'), 'utf8');

for (const { label } of Object.values(NAMED_AGENTS)) {
  // The docs write some names with other capitals than the app does.
  const named = new RegExp(`\\b${label}\\b`, 'i');
  for (const [where, text] of [
    ['README "Agents"', harnessSection],
    [`${DOCS_DIR}/harnesses.astro`, docsPages.find((page) => page.name.endsWith('/harnesses.astro')).text],
    ['website/public/llms.txt', llms],
  ]) {
    if (!named.test(text)) fail(`${where} is missing ${label}, an agent in src/agents/registry.ts.`);
  }
}

// 4. Every `ouijit` command in README and docs-page code fences exists in the
//    CLI, and (5) every CLI command appears in the docs pages.
const cli = await cliCommands();
if (!cli) {
  fail('src/cli/index.ts no longer parses its command line with parseAsync — this check is not running.');
} else {
  const decodeEntities = (s) => s.replaceAll('&amp;', '&').replaceAll('&lt;', '<').replaceAll('&gt;', '>');
  const fencesOf = (astro) =>
    [...astro.matchAll(/<pre[^>]*><code>([\s\S]*?)<\/code><\/pre>/g)].map((m) =>
      decodeEntities(m[1].replace(/^\{`/, '').replace(/`\}$/, '')),
    );

  // Each entry is one command's names, as its help lists them.
  const commandsOf = (groupPath) => {
    let commands = cli;
    for (const name of groupPath) commands = commands.find(({ names }) => names.includes(name))?.commands ?? [];
    return commands.map(({ names }) => names);
  };
  const isCommand = (groupPath, name) => commandsOf(groupPath).some((names) => names.includes(name));

  for (const [source, fences] of [
    ['README', [...readme.matchAll(/```(?:bash|sh|shell)?\n([\s\S]*?)```/g)].map((m) => m[1])],
    ...docsPages.map((page) => [page.name, fencesOf(page.text)]),
    ['CLI_REFERENCE', [cliReference]],
  ]) {
    const invocations = [...fences.join('\n').matchAll(/^ouijit\s+(\S+)(?:\s+(\S+))?/gm)];
    for (const [, group, sub] of invocations) {
      if (!isCommand([], group)) {
        fail(`${source} example uses unknown command: ouijit ${group}`);
      } else if (sub && !sub.startsWith('-') && !sub.startsWith('$') && !isCommand([group], sub)) {
        fail(`${source} example uses unknown subcommand: ouijit ${group} ${sub}`);
      }
    }
  }

  // 5. Coverage: walk the command tree; every leaf must be mentioned in the
  //    docs pages and in the agent reference, under one of its names.
  const coverageTargets = [
    { text: docsPages.map((p) => p.text).join('\n'), where: `${DOCS_DIR}/` },
    { text: cliReference, where: 'the agent CLI reference (CLI_REFERENCE in src/hookServer.ts)' },
  ];
  const requireDocumented = (groupPath, aliasSets) => {
    for (const names of aliasSets) {
      const children = commandsOf([...groupPath, names[0]]);
      if (children.length > 0) {
        requireDocumented([...groupPath, names[0]], children);
        continue;
      }
      for (const { text, where } of coverageTargets) {
        const documented = names.some((name) =>
          new RegExp(`ouijit\\s+${[...groupPath, name].join('\\s+')}\\b`).test(text),
        );
        if (!documented) {
          fail(`CLI command \`ouijit ${[...groupPath, names[0]].join(' ')}\` is not documented in ${where}.`);
        }
      }
    }
  };
  requireDocumented([], commandsOf([]));
}

// 6. Wherever a sandbox's author or an agent reads about the CLI, the sandbox contract is stated, from its constant.
const { SANDBOX_CONTRACT } = await importLeaf(path.join(REPO_ROOT, 'src', 'sandbox', 'contract.ts'));
if (!cliReference.includes('${SANDBOX_CONTRACT}')) fail('CLI_REFERENCE does not state ${SANDBOX_CONTRACT}.');
for (const page of ['cli', 'sandbox']) {
  const text = fs.readFileSync(path.join(REPO_ROOT, DOCS_DIR, `${page}.astro`), 'utf8');
  if (
    !/import \{ SANDBOX_CONTRACT \} from '[./]+\/src\/sandbox\/contract'/.test(text) ||
    !text.includes('{SANDBOX_CONTRACT}')
  )
    fail(`${DOCS_DIR}/${page}.astro does not state {SANDBOX_CONTRACT} from src/sandbox/contract.ts.`);
}
if (!llms.includes(SANDBOX_CONTRACT))
  fail(`website/public/llms.txt does not state the sandbox contract: "${SANDBOX_CONTRACT}"`);

if (failures.length > 0) {
  console.error(`Docs check failed:\n${failures.map((f) => `  - ${f}`).join('\n')}`);
  process.exit(1);
}
console.log('Docs check passed.');
