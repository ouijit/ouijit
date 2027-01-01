import { execFileSync, execSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, test } from 'vitest';
import { output } from './ouidProcess';
import type { CloneJob } from '../../../types';
import {
  root,
  devHome,
  sshLog,
  githubRepos,
  local,
  until,
  ouijit,
  chatWithStandin,
  machine,
  restartLocal,
} from './machinesHarness';

describe('another machine', () => {
  test('creates, clones and opens projects on a machine, spaces in their paths and all, the clone reaching GitHub with what that machine has', async () => {
    const { connection } = local;
    const devbox = machine('devbox');
    await connection.invoke('machines:set-enabled', ['devbox', true]);
    await connection.invoke('machines:install', ['devbox']);
    await until(devbox, (m) => m.status === 'connected', 'never connected');
    const claude = async () => (await devbox()).agents?.find((a) => a.agent === 'claude');
    await until(claude, (found) => found?.loggedIn === false, 'Claude was never found signed out');
    // Signed in there after connecting, it is seen as soon as Settings asks again.
    fs.writeFileSync(path.join(devHome, '.signed-in'), '');
    await connection.invoke('machines:refresh-agents', []);
    expect(await claude()).toMatchObject({ installed: true, version: '2.1.400', loggedIn: true });
    const projects = async () =>
      ((await connection.invoke('get-projects', [])) as { path: string }[]).map((p) => p.path);

    // Its own projects folder, named as this computer names paths there.
    const folder = (await connection.invoke('projects:get-default-folder', ['ssh://devbox/~'])) as string;
    expect(folder).toBe(`ssh://devbox${devHome}/Ouijit/projects`);
    expect(await connection.invoke('projects:get-default-folder', [])).toBe(path.join(root, 'Ouijit', 'projects'));

    const created = `${folder}/My Widget`;
    expect(await connection.invoke('create-project', [{ name: 'My Widget', parentDir: folder }])).toEqual({
      success: true,
      projectPath: created,
    });
    expect(fs.existsSync(path.join(devHome, 'Ouijit', 'projects', 'My Widget', '.git'))).toBe(true);
    expect(fs.existsSync(path.join(root, 'Ouijit'))).toBe(false);
    expect(await projects()).toContain(created);

    const legacy = path.join(devHome, 'Old Stuff', 'legacy app');
    fs.mkdirSync(legacy, { recursive: true });
    execSync('git init -q', { cwd: legacy });
    const opened = `ssh://devbox${legacy}`;
    expect(await connection.invoke('add-project', [opened])).toMatchObject({ success: true });
    expect(await projects()).toContain(opened);

    // The CLI does both by the machine's name or a path there; the project is made by the server on the machine.
    const api = (await connection.invoke('e2e:api', [])) as { url: string; credentialFile: string };
    const cli = (...args: string[]) => JSON.parse(ouijit(api.credentialFile, ...args)) as unknown;
    expect(cli('project', 'create', 'From The CLI', '--machine', 'devbox')).toEqual({
      success: true,
      projectPath: `${folder}/From The CLI`,
    });
    expect(fs.existsSync(path.join(devHome, 'Ouijit', 'projects', 'From The CLI', '.git'))).toBe(true);
    expect(() => cli('project', 'create', 'Nowhere', '--machine', 'nowhere')).toThrow(/No machine named nowhere/);
    const existing = path.join(devHome, 'existing');
    fs.mkdirSync(existing);
    execSync('git init -q', { cwd: existing });
    expect(cli('project', 'add', `ssh://devbox${existing}`)).toMatchObject({ success: true });
    expect(await projects()).toEqual(expect.arrayContaining([`${folder}/From The CLI`, `ssh://devbox${existing}`]));

    // Its image would live on the machine, out of this app's reach, so it keeps its initials.
    const logo = path.join(root, 'logo.png');
    fs.writeFileSync(logo, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const onMachine = `ssh://devbox${existing}`;
    expect(() => cli('--project', onMachine, 'project', 'icon', 'set', logo)).toThrow(/project on a machine/);
    expect(await connection.invoke('project:set-icon', [onMachine, new Uint8Array(8)])).toMatchObject({
      problem: 'machine',
    });

    const source = path.join(root, 'widget-source');
    fs.mkdirSync(source);
    fs.writeFileSync(path.join(source, 'README.md'), '# widget\n');
    execSync('git init -q && git add -A && git -c user.email=t@t -c user.name=t commit -q -m init', { cwd: source });
    execFileSync('git', ['clone', '-q', '--bare', source, path.join(githubRepos, 'acme', 'widget.git')]);

    // Each machine pushes its own clones, under its home, so one never wipes out another's.
    const pushed: unknown[][] = [];
    connection.onPush((channel, args) => {
      if (channel === 'clone:changed') pushed.push(args);
    });
    const jobs = async () => (await connection.invoke('clone:list', [])) as CloneJob[];
    const widget = { host: 'github.com', owner: 'acme', repo: 'widget' };
    const clientWork = `ssh://devbox${devHome}/Client Work`;
    const projectPath = `${clientWork}/widget`;
    expect(await connection.invoke('clone:start', [{ repo: widget, parentDir: clientWork }])).toEqual({
      success: true,
      projectPath,
    });
    const refused = await until(jobs, (list) => list.some((job) => job.status === 'failed'), 'the clone never failed');
    expect(refused).toEqual([expect.objectContaining({ projectPath, status: 'failed', noAccess: true })]);
    expect(pushed.at(-1)).toEqual([refused, `ssh://devbox${devHome}`]);
    expect(fs.readdirSync(path.join(devHome, 'Client Work'))).toEqual([]);

    // With the agent forwarded, the same clone goes through over SSH.
    await connection.invoke('machines:set-option', ['devbox', 'forwardAgent', true]);
    await until(
      async () => fs.readFileSync(sshLog, 'utf8'),
      (log) => log.includes(' -A -T devbox'),
      'never dialed with the agent',
    );
    await until(devbox, (m) => m.status === 'connected', 'never came back with the agent');
    await until(
      async () => fs.existsSync(path.join(devHome, '.ouijit', 'data', 'ouid', 'agent.sock')),
      (published) => published,
      'the agent was never published',
    );
    expect(await connection.invoke('clone:retry', [projectPath])).toEqual({ success: true, projectPath });
    await until(jobs, (list) => list.length === 0, 'the clone never landed');
    expect(await projects()).toContain(projectPath);
    const landed = path.join(devHome, 'Client Work', 'widget');
    expect(fs.readFileSync(path.join(landed, 'README.md'), 'utf8')).toBe('# widget\n');
    expect(execFileSync('git', ['remote', 'get-url', 'origin'], { cwd: landed, encoding: 'utf8' }).trim()).toBe(
      'git@github.com:acme/widget.git',
    );

    // Each is worked on there: a terminal in it starts on the machine, in the folder it names.
    for (const [project, there] of [
      [created, path.join(devHome, 'Ouijit', 'projects', 'My Widget')],
      [opened, legacy],
      [projectPath, landed],
    ]) {
      const spawned = (await connection.invoke('pty:spawn', [
        { cwd: project, projectPath: project, cols: 80, rows: 24 },
      ])) as { success: boolean; ptyId: string };
      expect(spawned).toMatchObject({ success: true });
      const printed = output(connection, spawned.ptyId);
      connection.send('pty:write', [spawned.ptyId, 'echo "in [$PWD]"\r']);
      await printed.waitFor(`in [${there}]`);
      connection.send('pty:kill', [spawned.ptyId]);
    }
  }, 120_000);

  test('a call goes to another machine only for what is there: a list is split, and text, Chat and a path here stay here', async () => {
    const { connection } = local;
    const { there, chat } = await chatWithStandin();
    const here = path.join(root, 'here');
    fs.mkdirSync(here);
    execSync('git init -q && git -c user.email=t@t -c user.name=t commit -q --allow-empty -m init', { cwd: here });
    expect(await connection.invoke('add-project', [here])).toMatchObject({ success: true });

    // A list naming projects on both machines is each one's to keep.
    const listed = async () =>
      ((await connection.invoke('get-projects', [])) as { path: string }[]).map((project) => project.path);
    const before = (await listed()).filter((p) => !p.startsWith('ssh://'));
    const reordered = [here, ...before.filter((p) => p !== here)];
    expect(await connection.invoke('reorder-projects', [[there, ...reordered]])).toEqual({ success: true });
    expect((await listed()).filter((p) => !p.startsWith('ssh://'))).toEqual(reordered);

    // What is written or typed here can quote a path there.
    const created = (await connection.invoke('task:create', [here, 'Look there', `${there} needs a look`])) as {
      task?: { taskNumber: number };
    };
    expect(created.task?.taskNumber).toBeTruthy();
    expect(await connection.invoke('task:get-all', [here])).toContainEqual(
      expect.objectContaining({ name: 'Look there' }),
    );
    const spawned = (await connection.invoke('pty:spawn', [{ cwd: here, projectPath: here, cols: 80, rows: 24 }])) as {
      ptyId: string;
    };
    const typed = output(connection, spawned.ptyId);
    connection.send('pty:write', [spawned.ptyId, `${there}/typed-here\r`]);
    await typed.waitFor('typed-here');
    connection.send('pty:kill', [spawned.ptyId]);

    // A project's own setting is kept where its project is, where that machine's ouid reads it.
    await connection.invoke('settings:set-global', [
      `worktree:${there}`,
      JSON.stringify({ mode: 'clean-checkout', base: null }),
    ]);
    expect(await chat('settings', 'worktree', 'get', '--project', there)).toMatchObject({ mode: 'clean-checkout' });

    // Chat, and what it follows, are this machine's.
    const followed = (await chat('task', 'create', 'Watched there', '--project', there)) as {
      task: { taskNumber: number };
    };
    await chat('chat', 'follow', String(followed.task.taskNumber), '--project', there);
    expect(await chat('chat', 'following')).toContainEqual(
      expect.objectContaining({ project: there, name: 'Watched there' }),
    );
    await connection.invoke('chat:unfollow', [`${there}#${followed.task.taskNumber}`]);
    expect(await chat('chat', 'following')).not.toContainEqual(expect.objectContaining({ name: 'Watched there' }));

    // An automation there is looked at there: its failing listing, seen here, leaves Inbox on its own machine.
    const watcher = (await chat(
      'automation',
      'create',
      'Watch there',
      '--project',
      there,
      '--instructions',
      'Watch.',
      '--endpoint',
      // An ACP agent with no command set fails as it starts, without an agent running there.
      '--agent',
      'acp',
    )) as { id: string };
    const thereGet = () =>
      chat('automation', 'get', watcher.id, '--machine', 'standin') as Promise<{
        state: string;
        needsYou: boolean;
      }>;
    await chat('automation', 'run', watcher.id, '--machine', 'standin');
    await until(thereGet, (a) => a.state === 'degraded', 'the run there never failed');
    expect(await thereGet()).toMatchObject({ needsYou: true });
    const listedHere = ((await connection.invoke('automations:list', [])) as { id: string; folder: string }[]).find(
      (a) => a.id === watcher.id,
    )!;
    expect(listedHere.folder.startsWith('ssh://standin/')).toBe(true);
    await connection.invoke('automations:seen', [listedHere.folder]);
    expect(await thereGet()).toMatchObject({ state: 'degraded', needsYou: false });
    // Failed lists it again, and the CLI dismisses it there too.
    for (let i = 0; i < 2; i++) {
      const before = (await chat('automation', 'logs', watcher.id, '--machine', 'standin')) as unknown[];
      await chat('automation', 'run', watcher.id, '--machine', 'standin');
      await until(
        () => chat('automation', 'logs', watcher.id, '--machine', 'standin') as Promise<{ outcome: string }[]>,
        (runs) => runs.length > before.length && runs[0].outcome !== 'running',
        'the run there never ended',
      );
    }
    expect(await thereGet()).toMatchObject({ state: 'failed', needsYou: true });
    expect(await chat('automation', 'dismiss', watcher.id, '--machine', 'standin')).toMatchObject({ needsYou: false });
    expect(await thereGet()).toMatchObject({ state: 'failed', needsYou: false });
    await chat('automation', 'delete', watcher.id, '--machine', 'standin');
  }, 120_000);

  // Last: it replaces the ouid every test above talks to.
  test('a server that starts dials the machines turned on, and lists their projects by name from its first answer', async () => {
    const { there } = await chatWithStandin();
    const named = ((await local.connection.invoke('get-projects', [])) as { path: string; name: string }[]).find(
      (project) => project.path === there,
    );
    expect(named?.name).toBeTruthy();
    await restartLocal();
    expect(await local.connection.invoke('get-projects', [])).toContainEqual(
      expect.objectContaining({ path: there, name: named!.name }),
    );
    await until(machine('standin'), (m) => m.status === 'connected', 'standin was never dialed');
  }, 60_000);
});
