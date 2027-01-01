import { execFileSync, execSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, test } from 'vitest';
import { output, pids } from './ouidProcess';
import { remoteHome, sshLog, agentSocket, keysSeen, local, until, machine, offline } from './machinesHarness';

describe('another machine', () => {
  test('installs ouid there only when asked, and its projects and terminals join this one, each call going to the machine it is about', async () => {
    const { connection } = local;
    const me = os.userInfo().username;
    expect(await connection.invoke('machines:ssh-hosts', [])).toEqual([
      { host: 'standin', target: `${me}@localhost:2200` },
      { host: 'bare', target: 'builder@bare:2200' },
    ]);
    expect(await connection.invoke('machines:list', [])).toEqual([]);
    const standin = machine('standin');
    const installed = path.join(remoteHome, '.ouijit', 'ouid');

    // Turned on, it is dialed, and says what installing would do, and does not.
    await connection.invoke('machines:set-enabled', ['standin', true]);
    await until(standin, (m) => m.status === 'needs_install', 'standin was never dialed');
    expect(await standin()).toMatchObject({ enabled: true, installs: expect.stringContaining('~/.ouijit/ouid') });
    expect(fs.existsSync(installed)).toBe(false);
    await connection.invoke('machines:install', ['standin']);
    expect(await standin()).toMatchObject({ status: 'connected', version: 'dev' });
    expect(fs.existsSync(path.join(installed, 'ouid.cjs'))).toBe(true);
    expect(fs.existsSync(path.join(installed, 'bin', 'ouijit-holder'))).toBe(true);
    expect(fs.readFileSync(sshLog, 'utf8')).toContain('-o ControlMaster=no -o BatchMode=yes');

    // A project on the machine, added from here under its ssh:// name.
    const repo = path.join(remoteHome, 'proj');
    fs.mkdirSync(repo);
    execSync('git init -q && git -c user.email=t@t -c user.name=t commit -q --allow-empty -m init', { cwd: repo });
    const remoteRepo = `ssh://standin${repo}`;
    const added = (await connection.invoke('add-project', [remoteRepo])) as { success: boolean; error?: string };
    expect(added).toMatchObject({ success: true });
    const projects = (await connection.invoke('get-projects', [])) as { path: string }[];
    expect(projects.map((p) => p.path)).toContain(remoteRepo);

    // Linear there reads with the key kept here, which never goes there.
    const linearThere = await connection.invoke('linear:connection', [remoteRepo, true]);
    expect(linearThere).toMatchObject({ connected: true, storage: 'relayed', viewer: { name: 'Ada' } });
    expect(linearThere).not.toHaveProperty('masked');
    expect(keysSeen).toEqual(['lin_api_kept_here']);

    // A terminal there: spawned, typed into and listed by id, like a local one.
    const spawned = (await connection.invoke('pty:spawn', [
      { cwd: remoteRepo, projectPath: remoteRepo, cols: 80, rows: 24 },
    ])) as { success: boolean; ptyId: string; error?: string };
    expect(spawned).toMatchObject({ success: true });
    const printed = output(connection, spawned.ptyId);
    connection.send('pty:write', [spawned.ptyId, 'echo "on $HOME"\r']);
    await printed.waitFor(`on ${remoteHome}`);
    const sessions = (await connection.invoke('pty:get-active-sessions', [])) as {
      ptyId: string;
      projectPath: string;
    }[];
    expect(sessions).toContainEqual(expect.objectContaining({ ptyId: spawned.ptyId, projectPath: remoteRepo }));

    // The CLI here lists the terminal there, and works on the machine's own tasks.
    const api = (await connection.invoke('e2e:api', [])) as { url: string; credentialFile: string };
    const cli = (...args: string[]) =>
      JSON.parse(
        execFileSync(process.execPath, [path.resolve(__dirname, '../../../../dist-cli/ouijit.js'), ...args], {
          env: { ...process.env, OUIJIT_API_URL: api.url, OUIJIT_CREDENTIAL_FILE: api.credentialFile },
          encoding: 'utf8',
        }),
      ) as unknown;
    expect(cli('session', 'list')).toContainEqual(
      expect.objectContaining({ sessionId: spawned.ptyId, projectPath: remoteRepo }),
    );
    expect(cli('task', 'create', 'On the machine', '--project', remoteRepo)).toMatchObject({ success: true });
    expect(cli('task', 'list', '--project', remoteRepo)).toContainEqual(
      expect.objectContaining({ name: 'On the machine' }),
    );

    connection.send('pty:kill', [spawned.ptyId]);
    await until(
      async () => (await connection.invoke('pty:get-active-sessions', [])) as { ptyId: string }[],
      (live) => !live.some((s) => s.ptyId === spawned.ptyId),
      'the remote terminal never ended',
    );
    await until(
      async () => pids(`--${spawned.ptyId.split('-').pop()}.sock`),
      (pids) => pids === '',
      'its process outlived it',
    );

    // With the agent forwarded, terminals there reach it at a path that outlives the connection that brought it.
    await connection.invoke('machines:set-option', ['standin', 'forwardAgent', true]);
    await until(
      async () => fs.readFileSync(sshLog, 'utf8'),
      (log) => log.includes(' -A -T standin'),
      'never dialed with the agent',
    );
    await until(standin, (m) => m.status === 'connected', 'never came back with the agent');
    const stable = path.join(remoteHome, '.ouijit', 'data', 'ouid', 'agent.sock');
    await until(
      async () => (fs.existsSync(path.dirname(stable)) ? fs.readlinkSync(stable, { encoding: 'utf8' }) : ''),
      (target) => target === agentSocket,
      'the agent was never published',
    );
    const withAgent = (await connection.invoke('pty:spawn', [
      { cwd: remoteRepo, projectPath: remoteRepo, cols: 80, rows: 24 },
    ])) as { ptyId: string };
    const agentPrinted = output(connection, withAgent.ptyId);
    connection.send('pty:write', [withAgent.ptyId, 'echo "agent=$SSH_AUTH_SOCK"\r']);
    await agentPrinted.waitFor(`agent=${stable}`);
    connection.send('pty:kill', [withAgent.ptyId]);

    // A rebuilt machine answers with another identity, and is not trusted until the user says so.
    const projectsBefore = (await connection.invoke('get-projects', [])) as { path: string }[];
    await offline('standin', remoteHome, () =>
      fs.rmSync(path.join(remoteHome, '.ouijit', 'data', 'ouid', 'identity.json')),
    );
    // Until it is trusted, its projects are the ones it last listed.
    const rebuilt = await until(standin, (m) => m.status === 'rebuilt', 'standin was never dialed');
    expect(await connection.invoke('get-projects', [])).toEqual(projectsBefore);
    expect(rebuilt).toMatchObject({ status: 'rebuilt', identity: { was: expect.stringMatching(/^\w{4}·\w{4}$/) } });
    expect(rebuilt.identity!.now).not.toBe(rebuilt.identity!.was);
    await connection.invoke('machines:trust', ['standin']);
    expect(await standin()).toMatchObject({ status: 'connected' });

    // An older ouid there keeps running, and talking, until the user updates it.
    const versionFile = path.join(installed, 'version');
    await offline('standin', remoteHome, () => fs.writeFileSync(versionFile, '0.0.0-alpha'));
    await connection.invoke('machines:connect', ['standin']);
    expect(await standin()).toMatchObject({
      status: 'connected',
      version: '0.0.0-alpha',
      update: { from: '0.0.0-alpha', to: 'dev' },
    });
    expect(fs.readFileSync(versionFile, 'utf8')).toBe('0.0.0-alpha');
    await connection.invoke('machines:install', ['standin']);
    const updated = await until(
      standin,
      (m) => m.status === 'connected' && m.version === 'dev',
      'never came back updated',
    );
    expect(updated.update).toBeUndefined();

    // A newer one is never replaced.
    await offline('standin', remoteHome, () => fs.writeFileSync(versionFile, '99.0.0'));
    await connection.invoke('machines:connect', ['standin']);
    const newer = await standin();
    expect(newer).toMatchObject({ status: 'connected', version: '99.0.0' });
    expect(newer.update).toBeUndefined();
    await connection.invoke('machines:install', ['standin']);
    expect(fs.readFileSync(versionFile, 'utf8')).toBe('99.0.0');

    // The task was the machine's: with it let go, this one has no such task.
    await connection.invoke('machines:set-enabled', ['standin', false]);
    let tasks: unknown = [];
    try {
      tasks = cli('task', 'list', '--project', remoteRepo);
    } catch {
      // no such project here
    }
    expect(tasks).not.toContainEqual(expect.objectContaining({ name: 'On the machine' }));
  }, 240_000);
});
