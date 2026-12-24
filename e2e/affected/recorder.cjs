/**
 * Loaded into the app before its own code, to record which of it a test runs
 * (see passes.mjs). Everything is recorded from the first line, as code that
 * ran unseen would let an edit to it go untested.
 */
const { Session } = require('node:inspector');
const { appendFileSync } = require('node:fs');
const { app } = require('electron');

const out = process.env.OUIJIT_E2E_RECORDING;
const write = (entry) => appendFileSync(out, `${JSON.stringify(entry)}\n`);
const COVERAGE = { callCount: false, detailed: true };

const main = new Session();
main.connect();
main.post('Profiler.enable');
main.post('Profiler.startPreciseCoverage', COVERAGE);
write({ launched: process.pid });
process.on('exit', () => {
  main.post('Profiler.takePreciseCoverage', (error, taken) => {
    if (!error) write({ exited: process.pid, scripts: taken.result.filter(({ url }) => url.endsWith('/main.cjs')) });
  });
});

const windows = new Map();
app.on('web-contents-created', (_event, contents) => {
  if (contents.getType() !== 'window') return;
  const { debugger: devtools } = contents;
  devtools.attach();
  // Kept by the window across navigations, so in place before the page's first script.
  void devtools.sendCommand('Profiler.enable').catch(() => {});
  void devtools.sendCommand('Profiler.startPreciseCoverage', COVERAGE).catch(() => {});

  // A page's record goes with it, so one that leaves before it was taken is a gap.
  let taken = true;
  const left = () => {
    if (!taken) write({ missed: true });
    taken = false;
  };
  contents.on('did-start-navigation', (event) => event.isMainFrame && !event.isSameDocument && left());
  contents.on('destroyed', left);
  windows.set(contents, async () => {
    const { result } = await devtools.sendCommand('Profiler.takePreciseCoverage');
    write({ scripts: result.filter(({ url }) => url.startsWith('file:')) });
    taken = true;
  });
  contents.on('destroyed', () => windows.delete(contents));
});

globalThis.takeRecording = () => Promise.all([...windows.values()].map((take) => take()));
