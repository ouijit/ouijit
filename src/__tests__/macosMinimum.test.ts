import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { buildHolder } from '../../scripts/build-holder.mjs';
import { checkMacosMinimum } from '../../scripts/check-macos-minimum.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-macos-minimum-'));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

test.skipIf(process.platform !== 'darwin')(
  'the terminal holder runs on every macOS the app does, and a build holding one that does not is refused',
  () => {
    const app = path.join(root, 'Ouijit.app');
    const plist = path.join(app, 'Contents', 'Info.plist');
    const holder = path.join(app, 'Contents', 'Resources', 'ouid', 'bin', 'ouijit-holder');
    fs.mkdirSync(path.dirname(plist), { recursive: true });
    fs.writeFileSync(
      plist,
      '<plist version="1.0"><dict><key>LSMinimumSystemVersion</key><string>13.0</string></dict></plist>',
    );
    buildHolder(holder);
    expect(() => checkMacosMinimum(app)).not.toThrow();

    execFileSync(
      'vtool',
      ['-arch', 'x86_64', '-set-build-version', 'macos', '26.0', '26.0', '-replace', '-output', holder, holder],
      { stdio: 'ignore' },
    );
    expect(() => checkMacosMinimum(app)).toThrow(/ouid\/bin\/ouijit-holder: .*26\.0/);
  },
);
