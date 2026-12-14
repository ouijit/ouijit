import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { capitalizeAppBundle } from '../macAppBundle';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function bundle(name: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-bundle-'));
  dirs.push(dir);
  const executable = path.join(dir, name, 'Contents', 'MacOS', 'ouijit');
  fs.mkdirSync(path.dirname(executable), { recursive: true });
  fs.writeFileSync(executable, '');
  return executable;
}

const caseInsensitive = (() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-case-'));
  fs.writeFileSync(path.join(dir, 'a'), '');
  const insensitive = fs.existsSync(path.join(dir, 'A'));
  fs.rmSync(dir, { recursive: true });
  return insensitive;
})();

test.runIf(caseInsensitive)(
  'an ouijit.app an update kept is renamed Ouijit.app once, and nothing else is touched',
  () => {
    const old = bundle('ouijit.app');
    const parent = path.dirname(path.dirname(path.dirname(path.dirname(old))));
    expect(capitalizeAppBundle(old)).toBe(path.join(parent, 'Ouijit.app'));
    expect(fs.readdirSync(parent)).toEqual(['Ouijit.app']);
    expect(fs.existsSync(old)).toBe(true);
    expect(capitalizeAppBundle(old)).toBeNull();

    const test = bundle('ouijit-test.app');
    expect(capitalizeAppBundle(test)).toBeNull();
    expect(fs.readdirSync(path.dirname(path.dirname(path.dirname(path.dirname(test)))))).toEqual(['ouijit-test.app']);
  },
);
