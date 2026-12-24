/** Loaded into the app before its own code: records what its main process and its windows run. */
const { app } = require('electron');
const { COVERAGE, write } = require('./recordScript.cjs');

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
