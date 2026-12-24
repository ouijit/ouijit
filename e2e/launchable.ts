import * as fs from 'node:fs';
import * as path from 'node:path';
import { hiddenElectron } from './hiddenElectron';

const BUILT = path.resolve(__dirname, '..', '.vite-e2e');
export const MAIN = path.join(BUILT, 'build', 'main.cjs');
const COMPLETE = path.join(BUILT, 'inputs.json');

/**
 * The Electron to launch, or Playwright's own when null. Throws rather than
 * let Electron start in a way that shows something on the user's screen: given
 * no app to run, it opens a dialog.
 */
export function launchableElectron(): string | null {
  for (const file of [MAIN, COMPLETE]) {
    if (!fs.existsSync(file)) throw new Error(`No finished e2e build (${file} is missing). Run node e2e/build.mjs.`);
  }
  if (process.platform !== 'darwin' || process.env.OUIJIT_E2E_HEADFUL === '1') return null;
  return hiddenElectron();
}

/** Keeps e2e/build.mjs from changing the build under this run, until what it returns is called. */
export function holdBuild(): () => void {
  const running = path.join(BUILT, 'running');
  const mark = path.join(running, String(process.pid));
  fs.mkdirSync(running, { recursive: true });
  fs.writeFileSync(mark, '');
  return () => fs.rmSync(mark, { force: true });
}
