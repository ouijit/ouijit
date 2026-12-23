// Writes ouid-blood/hooks_presets.blood from src/theme/presets.ts and the default instructions in
// src/chat/homeChatInstructions.ts, so the Blood ouid serves the same text as the app. Run again
// whenever either changes.
import { buildSync } from 'esbuild';
import { writeFileSync } from 'node:fs';
import path from 'node:path';

const repo = path.resolve(import.meta.dirname, '..');
function load(file) {
  const out = buildSync({ entryPoints: [path.join(repo, file)], bundle: true, format: 'cjs', platform: 'node', write: false });
  const module = { exports: {} };
  new Function('module', 'exports', out.outputFiles[0].text)(module, module.exports);
  return module.exports;
}
const blood = (text) => JSON.stringify(text).replaceAll('$', '$$$$');
const presets = blood(JSON.stringify(load('src/theme/presets.ts').PRESET_THEMES));
const instructions = blood(load('src/chat/homeChatInstructions.ts').DEFAULT_HOME_CHAT_INSTRUCTIONS);
writeFileSync(
  path.join(repo, 'ouid-blood/hooks_presets.blood'),
  `namespace ouid.hooks\n\n// Written by scripts/ouid-blood-presets.mjs.\n\npub const PRESET_THEMES_JSON: str = ${presets}\n\npub const DEFAULT_HOME_CHAT_INSTRUCTIONS: str = ${instructions}\n`,
);
