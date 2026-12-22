/**
 * `ouijit automation` through the real CLI group, router, database and an
 * automations folder under a tmpdir. No run starts here: deliveries that are
 * accepted wait for one.
 */

import { describe, test, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execSync } from 'node:child_process';
import { Command } from 'commander';
import { registerAutomationCommands } from '../../../cli/commands/automation';
import { registerSettingsCommands } from '../../../cli/commands/settings';
import { requireProject } from '../../../cli/detect';
import { startHookServer, stopHookServer } from '../../../hookServer';
import { getApiPort } from '../../../apiPort';
import { issueToken, revokeAllTokens } from '../../../apiAuth';
import { _resetCacheForTesting, addProject } from '../../../db';
import { setAutomationsRoot } from '../../../paths';
import { setTrashItem } from '../../../platform';
import { parseDefinition } from '../../../automations/folder';

vi.mock('../../../ptyManager', () => ({
  isPtyActive: () => false,
  callerTerminal: (ptyId: string) => ptyId,
  getPtySpawnContext: () => null,
  getPtyTaskContext: () => null,
}));

let tmp: string;
let project: string;
let automations: string;
const trashed: string[] = [];

class Exit extends Error {}

/** Runs the CLI; resolves with what it printed, and rejects with its error and exit status when it fails. */
async function ouijit(...args: string[]): Promise<any> {
  const out: string[] = [];
  const err: string[] = [];
  const stdout = vi.spyOn(process.stdout, 'write').mockImplementation((data) => (out.push(String(data)), true));
  const stderr = vi.spyOn(process.stderr, 'write').mockImplementation((data) => (err.push(String(data)), true));
  const exit = vi.spyOn(process, 'exit').mockImplementation(() => {
    throw new Exit();
  });
  process.exitCode = undefined;
  const program = new Command();
  program.exitOverride().option('--project <path>');
  registerAutomationCommands(program);
  registerSettingsCommands(program, () => requireProject(program.opts<{ project?: string }>().project));
  try {
    await program.parseAsync(args, { from: 'user' });
  } catch (error) {
    if (!(error instanceof Exit)) throw error;
    throw new Error(err.join('').trim());
  } finally {
    stdout.mockRestore();
    stderr.mockRestore();
    exit.mockRestore();
  }
  const printed = JSON.parse(out.join(''));
  if (process.exitCode) {
    process.exitCode = undefined;
    return { failed: true, ...printed };
  }
  return printed;
}

function as(scope: 'host' | 'sandbox'): void {
  revokeAllTokens();
  vi.stubEnv('OUIJIT_API_TOKEN', issueToken(`pty-${scope}`, scope));
  vi.stubEnv('OUIJIT_SESSION_ID', `pty-${scope}`);
}

beforeAll(async () => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-automations-')));
  project = path.join(tmp, 'meza');
  automations = path.join(tmp, 'automations');
  fs.mkdirSync(project);
  execSync('git init -q && git -c user.email=t@t -c user.name=t commit -q --allow-empty -m init', { cwd: project });
  setAutomationsRoot(automations);
  setTrashItem(async (p) => {
    trashed.push(p);
    fs.rmSync(p, { recursive: true, force: true });
  });
  await startHookServer();
});

afterAll(async () => {
  await stopHookServer();
  setAutomationsRoot(null);
  fs.rmSync(tmp, { recursive: true, force: true });
});

beforeEach(async () => {
  _resetCacheForTesting();
  fs.rmSync(automations, { recursive: true, force: true });
  await addProject(project);
  vi.stubEnv('OUIJIT_API_URL', `http://127.0.0.1:${getApiPort()}`);
  as('host');
});

describe('an automation is a folder', () => {
  test('created, read, edited, paused, resumed and deleted from the CLI, with its triggers in words', async () => {
    const created = await ouijit(
      '--project',
      project,
      'automation',
      'create',
      'Review meza PRs',
      '--instructions',
      'Review what asks for me.',
      '--every',
      '5m',
      '--on',
      'task-moved',
      '--in',
      'meza',
      '--to',
      'in_review',
      '--on',
      'pr-changed',
      '--change',
      'review-requested',
      '--endpoint',
      '--url',
      '--agent',
      'codex',
      '--sandbox',
      'nono',
    );
    expect(created).toMatchObject({
      id: 'review-meza-prs',
      name: 'Review meza PRs',
      project,
      state: 'active',
      agent: 'codex',
      sandbox: 'nono',
      runsIn: 'nono',
      startIn: project,
      cap: 30,
      timeLimit: 15,
      notes: '',
    });
    expect(created.triggers.map((t: { words: string }) => t.words)).toEqual([
      'Every 5 minutes',
      'A task in meza moves to In review',
      'A pull request in any project asks for your review',
      'When it’s called',
    ]);
    const endpoint = created.triggers[3];
    expect(endpoint.cli).toBe('ouijit automation trigger review-meza-prs --payload - --id <key>');
    expect(endpoint.address).toBe('http://127.0.0.1:7591/automations/review-meza-prs');
    expect(created.next).toBe(created.triggers[0].next);
    expect(created.next % (5 * 60_000)).toBe(0);

    // The folder is the automation: its file reads back as what was created.
    const file = fs.readFileSync(path.join(automations, 'review-meza-prs', 'automation.md'), 'utf8');
    expect(parseDefinition('review-meza-prs', file)).toMatchObject({ name: 'Review meza PRs', agent: 'codex' });

    await ouijit('--project', project, 'settings', 'tasks', 'set', '--agent', 'pi');
    const unnamed = await ouijit('--project', project, 'automation', 'create', 'Triage', '--instructions', 'Sort.');
    expect(unnamed).toMatchObject({ project, agent: 'pi' });
    await ouijit('automation', 'delete', unnamed.id);

    await ouijit('automation', 'create', 'Morning brief', '--instructions', 'Six lines.', '--at', 'weekdays 8:00');
    expect((await ouijit('automation', 'list', '--standalone')).map((a: { id: string }) => a.id)).toEqual([
      'morning-brief',
    ]);
    expect((await ouijit('--project', project, 'automation', 'list')).map((a: { id: string }) => a.id)).toEqual([
      'review-meza-prs',
    ]);
    const brief = await ouijit('automation', 'get', 'morning-brief');
    expect(brief).toMatchObject({ project: null, startIn: path.join(automations, 'morning-brief') });
    expect(brief.triggers[0].words).toBe('Every weekday at 8:00');

    const edited = await ouijit(
      'automation',
      'edit',
      'review-meza-prs',
      '--name',
      'Review PRs',
      '--cron',
      '0 9 * * 1-5',
    );
    expect(edited).toMatchObject({ id: 'review-meza-prs', name: 'Review PRs', agent: 'codex' });
    expect(edited.triggers.map((t: { words: string }) => t.words)).toEqual(['Every time cron matches 0 9 * * 1-5']);

    const paused = await ouijit('automation', 'pause', 'review-meza-prs');
    expect(paused).toMatchObject({ state: 'paused', next: null });
    expect(paused.triggers[0].next).toBeUndefined();
    expect(await ouijit('automation', 'resume', 'review-meza-prs')).toMatchObject({ state: 'active' });

    await expect(ouijit('automation', 'create', 'x', '--instructions', 'y', '--to', 'done')).rejects.toThrow(
      /--to filters the --on before it/,
    );
    await expect(ouijit('automation', 'create', 'x', '--instructions', 'y', '--every', 'often')).rejects.toThrow(
      /Not an interval/,
    );
    await expect(ouijit('automation', 'create', 'x', '--instructions', 'y', '--cron', '61 * * * *')).rejects.toThrow(
      /Not a cron field/,
    );

    expect(await ouijit('automation', 'delete', 'morning-brief')).toEqual({ deleted: 'morning-brief' });
    expect(trashed).toContain(path.join(automations, 'morning-brief'));
    await expect(ouijit('automation', 'get', 'morning-brief')).rejects.toThrow(/No automation morning-brief/);
  });
});

describe('the endpoint', () => {
  test('logs every call with what became of it, and a sandbox may call it but not change it', async () => {
    await ouijit('automation', 'create', 'File inbox', '--instructions', 'File it.', '--endpoint', '--cap', '2');
    const call = (...args: string[]) => ouijit('automation', 'trigger', 'file-inbox', ...args);

    expect(await call('--payload', '~/Inbox/a.pdf', '--id', 'a')).toMatchObject({ status: 'accepted' });
    expect(await call('--payload', '~/Inbox/a.pdf', '--id', 'a')).toMatchObject({ status: 'duplicate' });
    // Without --id a payload's own id is the key.
    expect(await call('--payload', '{"id":"evt_1","type":"invoice.payment_failed"}')).toMatchObject({
      status: 'accepted',
    });
    expect(await call('--id', 'c')).toMatchObject({ status: 'capped', failed: true });

    as('sandbox');
    expect(await call('--id', 'evt_1')).toMatchObject({ status: 'duplicate' });
    await expect(ouijit('automation', 'pause', 'file-inbox')).rejects.toThrow(/Forbidden/);
    await expect(ouijit('automation', 'create', 'Mine', '--instructions', 'x')).rejects.toThrow(/Forbidden/);

    as('host');
    await ouijit('automation', 'pause', 'file-inbox');
    expect(await call('--id', 'd')).toMatchObject({ status: 'paused', failed: true });
    await expect(call('--payload', 'x'.repeat(256 * 1024 + 1))).rejects.toThrow(/at most 256 KB/);

    const log = await ouijit('automation', 'logs', 'file-inbox', '--deliveries');
    // Each names the terminal that called.
    expect(
      log.map((d: { key: string; status: string; source: string; caller: { session: string } }) => [
        d.key,
        d.status,
        d.source,
        d.caller.session,
      ]),
    ).toEqual([
      ['d', 'paused', 'cli', 'pty-host'],
      ['evt_1', 'duplicate', 'cli', 'pty-sandbox'],
      ['c', 'capped', 'cli', 'pty-host'],
      ['evt_1', 'accepted', 'cli', 'pty-host'],
      ['a', 'duplicate', 'cli', 'pty-host'],
      ['a', 'accepted', 'cli', 'pty-host'],
    ]);
    expect(log[0].caller).toEqual({ session: 'pty-host', run: null, automation: null });

    const { secret } = await ouijit('automation', 'secret', 'file-inbox', '--rotate');
    expect(secret).toMatch(/^ouat_/);
    expect(JSON.stringify(await ouijit('automation', 'get', 'file-inbox'))).not.toContain(secret);
    await expect(ouijit('automation', 'trigger', 'no-such')).rejects.toThrow(/No automation no-such/);
  });
});
