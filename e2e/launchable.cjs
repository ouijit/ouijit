const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const electronPath = require('electron');

const BUILT = path.resolve(__dirname, '..', '.vite-e2e');
const MAIN = path.join(BUILT, 'build', 'main.cjs');
const COMPLETE = path.join(BUILT, 'inputs.json');

/**
 * The Electron to launch, or Playwright's own when undefined. Throws rather
 * than let Electron start in a way that shows something on the user's screen:
 * given no app to run, it opens a dialog.
 */
function launchableElectron() {
  for (const file of [MAIN, COMPLETE]) {
    if (!fs.existsSync(file)) throw new Error(`No finished e2e build (${file} is missing). Run node e2e/build.mjs.`);
  }
  if (process.platform !== 'darwin' || process.env.OUIJIT_E2E_HEADFUL === '1') return undefined;
  return hiddenElectron();
}

/**
 * A copy of Electron.app that macOS never gives a Dock icon or the menu bar.
 * It reads `LSUIElement` before running any of the app's code, so by the time
 * the app could ask for the same thing its icon has already shown.
 */
function hiddenElectron() {
  const stock = String(electronPath);
  const app = path.dirname(path.dirname(path.dirname(stock)));
  const version = fs.readFileSync(path.join(path.dirname(app), 'version'), 'utf8').trim();
  const cache = path.join(BUILT, `electron-${version}`);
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

/** Keeps e2e/build.mjs from changing the build under this run, until what it returns is called. */
function holdBuild() {
  const running = path.join(BUILT, 'running');
  const mark = path.join(running, String(process.pid));
  fs.mkdirSync(running, { recursive: true });
  fs.writeFileSync(mark, '');
  return () => fs.rmSync(mark, { force: true });
}

module.exports = { MAIN, launchableElectron, holdBuild };
