import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { expect, test } from 'vitest';
import { createDrivers } from '../../agents';
import { CHAT_AGENT_IDS, NAMED_AGENT_IDS, NAMED_AGENTS } from '../../agents/registry';
import { installWrapper } from '../../hookServer';
import { getWrapperBinDir } from '../../paths';
import { AGENT_LOGINS } from '../agentGuard';
import { cassettePath } from './chat/cassette';

const ROOT = path.resolve(import.meta.dirname, '../../..');

test('every agent in the registry has the parts that are its own', () => {
  const drivers = createDrivers({ name: 'test', title: 'Test', instructionsTag: 'test', dataDir: () => ROOT });
  installWrapper();

  const missing = CHAT_AGENT_IDS.filter((id) => drivers[id]?.id !== id).map((id) => `${id}: a driver`);
  for (const id of NAMED_AGENT_IDS) {
    const wrapper = path.join(getWrapperBinDir(), NAMED_AGENTS[id].command);
    if (!fs.existsSync(wrapper)) missing.push(`${id}: a terminal wrapper`);
    if (!fs.existsSync(cassettePath(id))) missing.push(`${id}: a recorded chat`);
    if (!(id in AGENT_LOGINS)) missing.push(`${id}: the login a recording links in`);
  }
  expect(missing).toEqual([]);
});

/** Files that name every agent because each one's own part is written or gathered there, under a type that needs them all. */
const GATHERS_PARTS = ['src/agents/registry.ts', 'src/agents/drivers/index.ts', 'src/hookServer.ts'];
const WINDOW = 4;

/** Where three agents are named within a few lines of each other, as a list of them does. */
function handWrittenLists(file: string): string[] {
  const names = NAMED_AGENT_IDS.map((id) => {
    const { command, label } = NAMED_AGENTS[id];
    return new RegExp(`\\b(${id}|${command}|${label})\\b`, 'i');
  });
  const lines = fs.readFileSync(path.join(ROOT, file), 'utf8').split('\n');
  const starts = lines.flatMap((line, at) => {
    const window = lines.slice(at, at + WINDOW).join('\n');
    const begins = names.some((name) => name.test(line));
    return begins && names.filter((name) => name.test(window)).length >= 3 ? [at] : [];
  });
  return starts.filter((at, i) => i === 0 || at - starts[i - 1] >= WINDOW).map((at) => `${file}:${at + 1}`);
}

test('nothing else writes the agents out by hand', () => {
  const files = execFileSync('git', ['ls-files', 'src', 'scripts', 'e2e'], { cwd: ROOT, encoding: 'utf8' })
    .split('\n')
    .filter((file) => /\.([cm]?[jt]sx?|sh)$/.test(file) && !file.startsWith('src/__tests__/'));
  const lists = files.filter((file) => fs.existsSync(path.join(ROOT, file))).flatMap(handWrittenLists);
  const gathered = lists.filter((at) => GATHERS_PARTS.includes(at.split(':')[0]));

  expect(lists.filter((at) => !gathered.includes(at))).toEqual([]);
  expect(gathered.filter((at) => at.startsWith('src/hookServer.ts'))).toHaveLength(1);
});
