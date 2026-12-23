// Writes the text the Blood ouid serves or installs exactly as today's ouid does:
// ouid-blood/hooks_presets.blood (preset themes, Chat's default instructions) from the source, and
// ouid-blood/hooks_wrappers.blood (what ouid installs under ~/.config: the agent wrappers, the
// hook script, the CLI references and shell integration) from what today's ouid writes when it
// starts in a throwaway home. Run again whenever any of it changes.
import { spawn } from 'node:child_process';
import { buildSync } from 'esbuild';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildOuid } from './build-ouid.mjs';

const repo = path.resolve(import.meta.dirname, '..');
const blood = (text) => JSON.stringify(text).replaceAll('$', '$$$$');

function load(file) {
  const out = buildSync({ entryPoints: [path.join(repo, file)], bundle: true, format: 'cjs', platform: 'node', write: false });
  const module = { exports: {} };
  new Function('module', 'exports', out.outputFiles[0].text)(module, module.exports);
  return module.exports;
}

const presets = blood(JSON.stringify(load('src/theme/presets.ts').PRESET_THEMES));
const instructions = blood(load('src/chat/homeChatInstructions.ts').DEFAULT_HOME_CHAT_INSTRUCTIONS);
writeFileSync(
  path.join(repo, 'ouid-blood/hooks_presets.blood'),
  `namespace ouid.hooks\n\n// Written by scripts/ouid-blood-embed.mjs.\n\npub const PRESET_THEMES_JSON: str = ${presets}\n\npub const DEFAULT_HOME_CHAT_INSTRUCTIONS: str = ${instructions}\n`,
);

const ouid = path.join(repo, 'dist-ouid', 'ouid.cjs');
await buildOuid(ouid);
const home = mkdtempSync(path.join(os.tmpdir(), 'ouid-embed-'));
const child = spawn(
  process.execPath,
  [ouid, `--user-data=${path.join(home, 'user-data')}`, `--worktrees=${path.join(home, 'worktrees')}`, `--resources=${path.join(repo, 'resources')}`],
  { env: { PATH: process.env.PATH, HOME: home, OUIJIT_E2E: '1', OUIJIT_E2E_STUB_AGENTS: '1' }, stdio: 'ignore' },
);
const config = path.join(home, '.config');
const marker = path.join(config, 'Ouijit', 'bin', 'ouijit-hook');
for (let i = 0; i < 200 && !existsSync(path.join(config, 'Ouijit', 'shell-integration')); i++) {
  await new Promise((resolve) => setTimeout(resolve, 50));
}
await new Promise((resolve) => setTimeout(resolve, 500));
child.kill('SIGTERM');
if (!existsSync(marker)) throw new Error('today’s ouid installed nothing');

// Copied from the build at start rather than embedded; the sentinel belongs to a one-time migration.
const skipped = new Set(['Ouijit/bin/ouijit', 'Ouijit/bin/nono', 'Ouijit/.migrated-to-wrapper']);
const files = [];
const walk = (dir) => {
  for (const name of readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full);
    else if (!skipped.has(path.relative(config, full))) files.push(full);
  }
};
walk(config);

const reference = readFileSync(path.join(config, 'Ouijit', 'ouijit-cli-reference.md'), 'utf8');
const entries = files.map((full) => {
  const text = readFileSync(full, 'utf8');
  const mode = statSync(full).mode & 0o777;
  const shared = text !== reference && text.endsWith(reference);
  return `    WrapperFile { path: ${blood(path.relative(config, full))}, mode: 0o${mode.toString(8)}, text: ${blood(shared ? text.slice(0, -reference.length) : text)}, then_reference: ${shared} },`;
});
writeFileSync(
  path.join(repo, 'ouid-blood/hooks_wrappers.blood'),
  `namespace ouid.hooks\n\n// Written by scripts/ouid-blood-embed.mjs from what today's ouid installs.\n\npub const CLI_REFERENCE: str = ${blood(reference)}\n\npub const WRAPPER_FILES: [WrapperFile; ${entries.length}] = [\n${entries.join('\n')}\n]\n`,
);
rmSync(home, { recursive: true, force: true });
