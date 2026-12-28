/** Agents written out by hand, where a new one would be left off without anything failing. */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { NAMED_AGENTS } from '../agents.mjs';

/** Where each agent's own part is written or gathered, under a type that needs them all, and how many times. */
const GATHERED = { 'src/agents/registry.ts': Infinity, 'src/agents/drivers/index.ts': Infinity, 'src/hookServer.ts': 1 };
const WINDOW = 4;
const MANY = 3;

const names = Object.entries(NAMED_AGENTS).map(
  ([id, { command, label }]) => new RegExp(`\\b(${id}|${command}|${label})\\b`, 'i'),
);
const named = (text) => names.filter((name) => name.test(text)).length;

/** The lines where `MANY` agents are named within `WINDOW` lines, as a list of them does. */
function listsIn(text) {
  if (named(text) < MANY) return [];
  const lines = text.split('\n');
  const starts = lines.flatMap((line, at) =>
    named(line) && named(lines.slice(at, at + WINDOW).join('\n')) >= MANY ? [at + 1] : [],
  );
  return starts.filter((at, i) => i === 0 || at - starts[i - 1] >= WINDOW);
}

export function handWrittenAgentLists(root) {
  return ['src', 'scripts', 'e2e'].flatMap((folder) =>
    fs
      .readdirSync(path.join(root, folder), { recursive: true })
      .map((name) => path.posix.join(folder, name.split(path.sep).join('/')))
      .filter((file) => /\.([cm]?[jt]sx?|sh)$/.test(file) && !file.startsWith('src/__tests__/'))
      .flatMap((file) => {
        const lists = listsIn(fs.readFileSync(path.join(root, file), 'utf8'));
        return lists.length > (GATHERED[file] ?? 0) ? lists.map((line) => `${file}:${line}`) : [];
      }),
  );
}
