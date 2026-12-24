import { afterEach, expect, test, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { trashItem } from '../platform';
import { trashed } from './agentGuard';
import { writeFakeExecutable } from './fakeExecutable';

const folder = (name: string) => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-platform-')), name);
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'kept.txt'), 'kept\n');
  return dir;
};

afterEach(() => {
  vi.unstubAllEnvs();
});

test('a folder goes to the Trash through the trash on PATH, and stays where it was if that fails', async () => {
  const moved = folder('moved-away');
  await trashItem(moved);
  expect(fs.existsSync(moved)).toBe(false);
  expect(fs.readFileSync(path.join(trashed('moved-away')[0], 'kept.txt'), 'utf8')).toBe('kept\n');

  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-failing-trash-'));
  writeFakeExecutable(path.join(bin, 'trash'), '#!/bin/sh\nexit 1\n');
  vi.stubEnv('PATH', `${bin}${path.delimiter}${process.env.PATH}`);
  const stays = folder('stays');
  await expect(trashItem(stays)).rejects.toThrow();
  expect(fs.existsSync(path.join(stays, 'kept.txt'))).toBe(true);
});

test.runIf(process.platform === 'linux')(
  'with no trash on PATH, Linux uses the freedesktop Trash, with a record to restore each from',
  async () => {
    const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-xdg-data-'));
    vi.stubEnv('PATH', fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-no-trash-')));
    vi.stubEnv('XDG_DATA_HOME', data);
    const first = folder('notes');
    const second = folder('notes');
    await trashItem(first);
    await trashItem(second);

    const trash = path.join(data, 'Trash');
    expect(fs.readdirSync(path.join(trash, 'files')).sort()).toEqual(['notes', 'notes.2']);
    expect(fs.readFileSync(path.join(trash, 'files', 'notes.2', 'kept.txt'), 'utf8')).toBe('kept\n');
    expect(fs.readFileSync(path.join(trash, 'info', 'notes.2.trashinfo'), 'utf8')).toMatch(
      new RegExp(`^\\[Trash Info\\]\\nPath=${second}\\nDeletionDate=\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\d\\n$`),
    );
  },
);
