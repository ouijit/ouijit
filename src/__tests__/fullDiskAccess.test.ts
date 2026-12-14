import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { MessageBoxOptions, MessageBoxReturnValue } from 'electron';
import { afterEach, describe, expect, test } from 'vitest';
import { hasFullDiskAccess } from '../fullDiskAccess';
import { askForServerFullDiskAccess, FULL_DISK_ACCESS_PANE } from '../fullDiskAccessSheet';

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) {
    fs.chmodSync(path.join(home, 'Library', 'Safari'), 0o700);
    fs.rmSync(home, { recursive: true, force: true });
  }
});

describe.skipIf(process.platform !== 'darwin' || process.getuid?.() === 0)('Full Disk Access', () => {
  test('is told from what only it can read, never assumed missing where nothing says so', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fda-'));
    homes.push(home);
    expect(hasFullDiskAccess(home)).toBe(true);

    const safari = path.join(home, 'Library', 'Safari');
    fs.mkdirSync(safari, { recursive: true });
    fs.chmodSync(safari, 0o000);
    expect(hasFullDiskAccess(home)).toBe(false);

    fs.chmodSync(safari, 0o700);
    expect(hasFullDiskAccess(home)).toBe(true);
  });
});

describe('asking for the background server’s Full Disk Access', () => {
  test('asks once, only when the app has it and the server lacks it, opens the pane and shows the server, and stays quiet once dismissed', async () => {
    const shown: MessageBoxOptions[] = [];
    const opened: string[] = [];
    const revealed: string[] = [];
    let dismissed = false;
    let answer: MessageBoxReturnValue = { response: 0, checkboxChecked: false };
    const ask = (appHasIt: boolean, serverHasIt: boolean) =>
      askForServerFullDiskAccess({
        appHasIt,
        serverHasIt: async () => serverHasIt,
        serverApp: '/install/current/Ouijit.app',
        dismissed,
        dismiss: async () => void (dismissed = true),
        show: async (options) => (shown.push(options), answer),
        openPane: async (url) => void opened.push(url),
        reveal: (file) => void revealed.push(file),
      });

    await ask(false, false);
    await ask(true, true);
    expect(shown).toHaveLength(0);

    await ask(true, false);
    expect(shown).toHaveLength(1);
    expect(shown[0].buttons).toEqual(['Open Full Disk Access', 'Not Now']);
    expect(opened).toEqual([FULL_DISK_ACCESS_PANE]);
    expect(revealed).toEqual(['/install/current/Ouijit.app']);

    answer = { response: 1, checkboxChecked: true };
    await ask(true, false);
    expect(opened).toHaveLength(1);
    await ask(true, false);
    expect(shown).toHaveLength(2);
  });
});
