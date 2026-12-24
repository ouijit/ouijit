import { describe, test, expect, beforeAll, afterAll, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { writeFakeExecutable } from './fakeExecutable';

// A shell of the user's own: as a login shell it reads `~/.zprofile`, and `~/.zshrc` too when interactive, then runs the command.
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-userenv-'));
const rc = path.join(home, '.zshrc');
const shell = path.join(home, 'shell');
const saved = { ...process.env };

function writeRc(lines: string[]): void {
  fs.writeFileSync(rc, lines.join('\n') + '\n');
  // Later than the last read, as an edit after it would be.
  const later = new Date(Date.now() + 5000);
  fs.utimesSync(rc, later, later);
}

beforeAll(() => {
  writeFakeExecutable(
    shell,
    '#!/bin/sh\n. "$HOME/.zprofile"\ncase "$1" in *i*) . "$HOME/.zshrc" ;; esac\nexec /bin/sh -c "$2"\n',
  );
  fs.writeFileSync(path.join(home, '.zprofile'), 'export PATH="/login/bin:$PATH"\n');
  writeRc([
    'export GRAFANA_TOKEN=secret-1',
    'export NVM_DIR="$HOME/.nvm"',
    'export MULTILINE="first',
    'second"',
    'export PATH="/opt/tools/bin:$PATH"',
  ]);
  process.env.HOME = home;
  process.env.SHELL = shell;
  process.env.PATH = '/usr/bin:/bin:/launch/only';
  delete process.env.OUIJIT_E2E_STUB_AGENTS;
  delete process.env.GRAFANA_TOKEN;
  delete process.env.NVM_DIR;
});

afterAll(() => {
  for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
  Object.assign(process.env, saved);
  fs.rmSync(home, { recursive: true, force: true });
});

describe("the user's environment", () => {
  test('comes from their shell, all of it, and again once a startup file changes; a sandbox gets only its PATH', async () => {
    vi.resetModules();
    const { loadUserEnv, refreshUserEnv } = await import('../userEnv');
    const { hostEnv } = await import('../sessionEnv');
    await loadUserEnv();

    expect(process.env.GRAFANA_TOKEN).toBe('secret-1');
    expect(process.env.NVM_DIR).toBe(path.join(home, '.nvm'));
    expect(process.env.MULTILINE).toBe('first\nsecond');
    // The login shell's PATH, then what the interactive setup adds to it.
    const dirs = process.env.PATH!.split(path.delimiter);
    expect(dirs.slice(0, 5)).toEqual(['/login/bin', '/usr/bin', '/bin', '/launch/only', '/opt/tools/bin']);
    // What only describes the shell that was read stays out.
    expect(process.env.SHLVL).toBe(saved.SHLVL);
    expect(process.env.DISABLE_AUTO_UPDATE).toBe(saved.DISABLE_AUTO_UPDATE);

    // A sandboxed session gets the shell's PATH and none of what it exports.
    const sandboxed = await hostEnv({ provider: 'nono', settings: home });
    expect(sandboxed.GRAFANA_TOKEN).toBeUndefined();
    expect(sandboxed.NVM_DIR).toBeUndefined();
    expect(sandboxed.PATH).toBe(process.env.PATH);
    expect((await hostEnv(null)).GRAFANA_TOKEN).toBe('secret-1');

    // Unchanged, nothing is read again.
    await refreshUserEnv();
    expect(process.env.GRAFANA_TOKEN).toBe('secret-1');

    // A key added and one removed show up for the next process without a relaunch.
    writeRc(['export GRAFANA_TOKEN=secret-2', 'export PATH="/opt/tools/bin:$PATH"']);
    await refreshUserEnv();
    expect(process.env.GRAFANA_TOKEN).toBe('secret-2');
    expect(process.env.NVM_DIR).toBeUndefined();
    expect(process.env.MULTILINE).toBeUndefined();
  });
});
