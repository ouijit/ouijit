import * as fs from 'node:fs';
import * as path from 'node:path';
import { ROOT, currentState, forgetPass, prune, recordPass, rememberTests } from './passes.mjs';

const fileOf = (test) => path.relative(ROOT, test.location.file);

/** Keeps each pass for the next run. A test that did not pass at once has none. */
export default class PassReporter {
  state = currentState();
  whole = JSON.parse(process.env.OUIJIT_E2E_WHOLE_FILES ?? '[]');

  onBegin(_config, suite) {
    for (const file of this.whole) {
      const tests = suite.allTests().filter((test) => fileOf(test) === file);
      const named = tests.map((test) => ({ id: test.id, title: test.titlePath().slice(2).join(' › ') }));
      rememberTests(file, this.state.context(file), named);
    }
  }

  onTestEnd(test, result) {
    const dir = path.join(process.env.OUIJIT_E2E_RECORDINGS, test.id);
    const passed = test.outcome() === 'expected' || (test.outcome() === 'skipped' && !fs.existsSync(dir));
    if (!passed || result.retry > 0) return forgetPass(test.id);
    const recordings = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
    recordPass(
      test.id,
      recordings.map((name) => readEntries(path.join(dir, name))),
      this.state.outputs,
    );
    fs.rmSync(dir, { recursive: true, force: true });
  }

  onEnd() {
    prune(this.state.testFiles);
  }

  printsToStdio() {
    return false;
  }
}

const readEntries = (file) =>
  fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
