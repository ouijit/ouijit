import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { hasFullDiskAccess, privacySettingsUrl } from '../fullDiskAccess';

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

test('Privacy Settings opens on Full Disk Access, or on Privacy & Security where macOS no longer takes the anchor', () => {
  expect(privacySettingsUrl('15.4')).toBe('x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles');
  expect(privacySettingsUrl('27.2.1')).toContain('Privacy_AllFiles');
  expect(privacySettingsUrl('27.3')).toBe('x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension');
  expect(privacySettingsUrl('28.0')).toBe('x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension');
});
