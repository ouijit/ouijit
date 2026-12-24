import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import electronPath from 'electron';

/**
 * A copy of Electron.app that macOS never gives a Dock icon or the menu bar.
 * It reads `LSUIElement` before running any of the app's code, so by the time
 * the app could ask for the same thing its icon has already shown.
 */
export function hiddenElectron(): string {
  const stock = electronPath as unknown as string;
  const app = path.dirname(path.dirname(path.dirname(stock)));
  const version = fs.readFileSync(path.join(path.dirname(app), 'version'), 'utf8').trim();
  const cache = path.resolve(__dirname, '..', '.vite-e2e', `electron-${version}`);
  const hidden = path.join(cache, path.relative(path.dirname(app), stock));
  if (fs.existsSync(hidden)) {
    const info = fs.readFileSync(path.join(cache, path.basename(app), 'Contents', 'Info.plist'), 'utf8');
    if (!/<key>LSUIElement<\/key>\s*<true\/>/.test(info))
      throw new Error(`${cache} would show in the Dock. Delete it.`);
    return hidden;
  }

  // Made aside and moved into place, as another run may be making it too.
  const making = fs.mkdtempSync(`${cache}-`);
  const copy = path.join(making, path.basename(app));
  execFileSync('cp', ['-Rc', app, copy]);
  execFileSync('plutil', ['-insert', 'LSUIElement', '-bool', 'true', path.join(copy, 'Contents', 'Info.plist')]);
  try {
    fs.renameSync(making, cache);
  } catch (error) {
    fs.rmSync(making, { recursive: true, force: true });
    if (!fs.existsSync(hidden)) throw error;
  }
  return hidden;
}
