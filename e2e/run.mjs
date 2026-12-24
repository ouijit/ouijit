/**
 * Builds the app and runs the e2e tests an edit can affect.
 *
 *   npm run test:e2e              the tests whose last pass no longer holds
 *   npm run test:e2e -- --full    every test; CI always does
 *   npm run test:e2e -- <args>    whatever Playwright makes of the arguments
 */
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ROOT, affected, currentState } from './affected/passes.mjs';

const args = process.argv.slice(2).filter((arg) => arg !== '--full');
const full = args.length < process.argv.length - 2;
const node = (script, ...rest) => {
  const { status } = spawnSync(process.execPath, [script, ...rest], { cwd: ROOT, stdio: 'inherit' });
  if (status !== 0) process.exit(status ?? 1);
};
const playwright = (...rest) =>
  node('node_modules/@playwright/test/cli.js', 'test', '--config', 'e2e/playwright.config.ts', ...rest);

node('e2e/build.mjs');

if (process.env.CI || process.env.RECORD_E2E_CHAT === '1') {
  playwright(...args);
  process.exit(0);
}

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-e2e-recordings-'));
process.on('exit', () => fs.rmSync(scratch, { recursive: true, force: true }));
process.env.OUIJIT_E2E_RECORDINGS = scratch;

const state = currentState();
if (args.length > 0) {
  playwright(...args);
} else {
  const { whole, single, holding } = full ? { whole: state.testFiles, single: [], holding: 0 } : affected(state);
  process.env.OUIJIT_E2E_WHOLE_FILES = JSON.stringify(whole);
  if (holding > 0) console.log(`${holding} e2e tests unaffected since they passed; --full runs every one.`);
  if (whole.length + single.length > 0) {
    const list = path.join(scratch, 'tests');
    fs.writeFileSync(
      list,
      [...whole.map((file) => path.basename(file)), ...single.map(({ title }) => title)].join('\n'),
    );
    playwright('--test-list', list);
  }
}
