/**
 * Loaded into the app before anything else in an e2e run. What Electron or the
 * app would show on the user's screen ends the app with the reason on stderr
 * instead; Electron shows its own dialog for an error nothing else handles.
 */
const { app, dialog, shell } = require('electron');

function end(reason) {
  process.stderr.write(`Ended by e2e/silent.cjs: ${reason}\n`);
  process.exit(1);
}

process.on('uncaughtException', (error) => end(error?.stack ?? error));
for (const [name, api] of Object.entries({ dialog, shell })) {
  for (const method in api) {
    if (/^(show|open)/.test(method)) api[method] = (...args) => end(`${name}.${method}(${JSON.stringify(args)})`);
  }
}

// On Linux the tests' own display is nobody's screen.
if (process.platform === 'darwin') {
  app.on('browser-window-created', (_event, window) => window.once('show', () => end('a window was shown')));
}
app.commandLine.appendSwitch('disable-notifications');
app.commandLine.appendSwitch('mute-audio');

// Past here only Chromium has work left: it flushes its profile, which takes a
// minute or more while other programs keep the disk busy.
app.on('quit', () => {
  process.emit('exit', 0);
  process.kill(process.pid, 'SIGKILL');
});
