/**
 * Loaded into the app's main process and into ouid before their own code, to
 * record which of it a test runs (see passes.mjs). Everything is recorded from
 * the first line, as code that ran unseen would let an edit to it go untested.
 */
const { Session } = require('node:inspector');
const { appendFileSync } = require('node:fs');
const { basename } = require('node:path');

const COVERAGE = { callCount: false, detailed: true };
const script = process.versions.electron ? 'main.cjs' : basename(process.argv[1]);
const out = `${process.env.OUIJIT_E2E_RECORDING}.${process.pid}`;
const write = (entry) => appendFileSync(out, `${JSON.stringify(entry)}\n`);

const session = new Session();
session.connect();
session.post('Profiler.enable');
session.post('Profiler.startPreciseCoverage', COVERAGE);
write({ launched: script });
process.on('exit', () => {
  session.post('Profiler.takePreciseCoverage', (error, taken) => {
    if (!error) write({ exited: true, scripts: taken.result.filter(({ url }) => url.endsWith(`/${script}`)) });
  });
});

module.exports = { COVERAGE, write };
