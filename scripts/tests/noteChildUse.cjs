/**
 * Loaded first by the ouid the tests build and by the scripts they run. Each
 * line is written as it is noted, since many are killed. One started without
 * the test's environment writes where every test file of the run looks.
 */

const fs = require('node:fs');
const path = require('node:path');
const { registerHooks } = require('node:module');
const { fileURLToPath } = require('node:url');
const { noteUse } = require('./noteUse.cjs');

const root = path.resolve(__dirname, '..', '..');
const USES = path.join(root, 'node_modules', '.cache', 'tests', 'uses');
const file = process.env.TEST_FILE_USES ?? path.join(USES, 'anyone');

fs.mkdirSync(path.dirname(file), { recursive: true });
const descriptor = fs.openSync(file, 'a');
const written = new Set();
const write = (line) => {
  if (written.has(line)) return;
  written.add(line);
  fs.writeSync(descriptor, `${line}\n`);
};
write(`ran\t${path.relative(root, process.argv[1] ?? '')}`);

globalThis.__noteEntered = (name, body) => write(`entered\t${name}\t${body}`);
noteUse(root, {
  path: (name, kind) => write(`${kind}\t${name}`),
  command: (text) => write(`command\t${JSON.stringify(text)}`),
});
registerHooks({
  load(url, context, nextLoad) {
    const loaded = url.startsWith(`file://${root}/`) ? path.relative(root, fileURLToPath(url)) : null;
    if (loaded && !loaded.startsWith('node_modules/')) write(`file\t${loaded}`);
    return nextLoad(url, context);
  },
});
