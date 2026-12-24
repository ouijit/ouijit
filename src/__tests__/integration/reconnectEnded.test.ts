import { test, expect, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { endAllPtys, isPtyActive, reconnectPty, spawnPty, writeToPty } from '../../ptyManager';
import { getShellIntegrationDir, installShellIntegration } from '../../shellIntegration';

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-reconnect-ended-')));
// Without one, zsh opens its first-run setup instead of running the command.
fs.writeFileSync(path.join(tmp, '.zshrc'), '');
installShellIntegration(getShellIntegrationDir());

afterAll(() => {
  endAllPtys();
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function shell(said: string, exitCode: number): Promise<string> {
  const started = await spawnPty({ cwd: tmp, projectPath: tmp, label: 'Done', env: { ZDOTDIR: tmp } });
  if (!started.success) throw new Error(started.error);
  const ptyId = started.ptyId!;
  await expect.poll(() => reconnectPty(ptyId).bufferedOutput, { timeout: 10_000 }).toContain('\x1b[?2004h');
  writeToPty(ptyId, `echo ${said}; exit ${exitCode}\r`);
  await expect.poll(() => isPtyActive(ptyId), { timeout: 10_000 }).toBe(false);
  return ptyId;
}

test('a terminal that has just ended still answers a reconnect, with its output and how it ended, until it is forgotten', async () => {
  const passed = await shell('tidied', 0);
  const failed = await shell('broke', 3);

  expect(reconnectPty(passed)).toMatchObject({ success: true, exitCode: 0 });
  expect(reconnectPty(passed).bufferedOutput).toContain('tidied');
  expect(reconnectPty(failed)).toMatchObject({ success: true, exitCode: 3 });
  expect(reconnectPty(failed).bufferedOutput).toContain('broke');

  const running = await spawnPty({ cwd: tmp, projectPath: tmp, label: 'Shell', env: { ZDOTDIR: tmp } });
  expect(reconnectPty(running.ptyId!)).toMatchObject({ success: true });
  expect(reconnectPty(running.ptyId!)).not.toHaveProperty('exitCode');

  endAllPtys();
  expect(reconnectPty(passed)).toMatchObject({ success: false });
}, 40_000);
