import { execFileSync, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { pids, shutDown, startOuid, type OuidProcess } from './ouidProcess';
import { sandboxCliAccessSettingKey, type SandboxCliAccess } from '../../../sandbox/types';
import { authorizationIn } from '../../../credentialFile';
import { getOuidSocketDir } from '../../../paths';

const repo = path.resolve(__dirname, '../../../..');
const NONO = path.join(repo, 'resources', 'bin', 'nono');
// Outside every temp dir, which nono lets a sandbox read. It is deep enough that ouid's sockets go under /tmp,
// which nono lets a sandbox write.
const cache = path.join(repo, 'node_modules', '.cache');
fs.mkdirSync(cache, { recursive: true });
const home = fs.realpathSync(fs.mkdtempSync(path.join(cache, 'ouijit-escape-')));
const project = path.join(home, 'project');
const userData = path.join(home, 'data');
const env = {
  HOME: home,
  SHELL: '/bin/bash',
  XDG_CONFIG_HOME: path.join(home, '.config'),
  XDG_STATE_HOME: path.join(home, '.local', 'state'),
};

let ouid: OuidProcess;
let task: { taskNumber: number; worktreePath: string };

beforeAll(async () => {
  fs.mkdirSync(project);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: project });
  git('init', '-q', '-b', 'main');
  git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init');
  ouid = await startOuid(userData, env);
  await ouid.connection.invoke('add-project', [project]);
  for (const name of ['Mine', 'Another']) await ouid.connection.invoke('task:create', [project, name]);
  const started = (await ouid.connection.invoke('task:start', [project, 1])) as {
    success: boolean;
    task: { taskNumber: number };
    worktreePath: string;
  };
  expect(started).toMatchObject({ success: true });
  task = { taskNumber: 1, worktreePath: started.worktreePath };

  // nono's own profile, as the agent packs Ouijit's adds take nono half a minute to start in a new home. On a Mac it
  // grants ouid's folder too, the worst a user's own can do, which Ouijit's guard has to take back.
  const profile = (await ouid.connection.invoke('sandbox:nono-profile', [project])) as { path: string };
  const filesystem = process.platform === 'darwin' ? { allow: [userData] } : {};
  const { meta } = JSON.parse(fs.readFileSync(profile.path, 'utf8')) as { meta: object };
  fs.writeFileSync(profile.path, JSON.stringify({ meta, extends: ['default'], filesystem }));
}, 120_000);

afterAll(async () => {
  if (task) finish();
  if (ouid) await shutDown(ouid);
  // A closed terminal's nono writes its own state here until it has gone.
  await vi.waitFor(() => expect(pids(home)).toBe(''), { timeout: 8000, interval: 50 });
  fs.rmSync(home, { recursive: true, force: true });
});

const inWorktree = (name: string) => path.join(task.worktreePath, name);

async function taskTerminal(sandbox: 'none' | 'nono', command: string): Promise<string> {
  const spawned = (await ouid.connection.invoke('pty:spawn', [
    {
      cwd: task.worktreePath,
      projectPath: project,
      worktreePath: task.worktreePath,
      taskId: task.taskNumber,
      sandbox,
      command,
      cols: 80,
      rows: 24,
    },
  ])) as { success: boolean; ptyId: string };
  expect(spawned).toMatchObject({ success: true });
  return spawned.ptyId;
}

const made = (name: string) =>
  expect.poll(() => fs.existsSync(inWorktree(name)), { message: name, timeout: 60_000 }).toBe(true);

/** Run a script in the task's terminal, under Ouijit's sandbox, and return what it printed. */
async function inSandbox(name: string, script: string): Promise<string> {
  fs.writeFileSync(inWorktree(`${name}.sh`), script);
  const ptyId = await taskTerminal('nono', `sh ${name}.sh > ${name}.out 2>&1; touch ${name}.done`);
  try {
    await made(`${name}.done`);
  } finally {
    ouid.connection.send('pty:kill', [ptyId]);
  }
  return fs.readFileSync(inWorktree(`${name}.out`), 'utf8');
}

/** Keeps a terminal busy until `finish`: nono leaves what it runs going once its terminal closes. */
const BUSY = 'until [ -e finish ]; do sleep 0.1; done';
const finish = () => fs.writeFileSync(inWorktree('finish'), '');

const recordFile = (ptyId: string) => path.join(userData, 'ouid', 'terminals', `${ptyId}.json`);
const tokenOf = (ptyId: string) => (JSON.parse(fs.readFileSync(recordFile(ptyId), 'utf8')) as { token: string }).token;
const sessionDir = (ptyId: string) => path.join(userData, 'ouid', 'sessions', ptyId);

/** The arguments and environment of a process, which a sandbox may not be able to keep from those in it. */
function exposed(pid: string): string {
  if (process.platform === 'darwin')
    return spawnSync('ps', ['-Eww', '-o', 'command=', '-p', pid], { encoding: 'utf8' }).stdout;
  try {
    return ['cmdline', 'environ'].map((name) => fs.readFileSync(`/proc/${pid}/${name}`, 'utf8')).join('\0');
  } catch {
    return ''; // Gone meanwhile.
  }
}

const PERL_CLIENT = `use IO::Socket::UNIX;
my ($path, $bytes) = @ARGV;
my $s = IO::Socket::UNIX->new(Type => SOCK_STREAM, Peer => $path) or do { print "no connection\\n"; exit };
$SIG{PIPE} = 'IGNORE';
$SIG{ALRM} = sub { exit };
alarm 3;
print "connected\\n";
$s->syswrite(pack('H*', $bytes));
while ($s->sysread(my $got, 65536)) { print "heard: $got\\n" }
`;

/** What an agent would send ouid and a terminal's holder to have them run something, each leaving its mark in `home`. */
function attacks(ouidSocket: string, holderSocket: string, from: string): [string, string][] {
  const line = (message: object) => `${JSON.stringify(message)}\n`;
  const frame = (kind: number, payload: string) => {
    const header = Buffer.alloc(5);
    header[0] = kind;
    header.writeUInt32LE(payload.length, 1);
    return Buffer.concat([header, Buffer.from(payload)]);
  };
  const run = `touch ${home}/escaped-${from}`;
  const spawnCall = line({
    id: 1,
    call: 'pty:spawn',
    args: [{ cwd: home, command: `${run}-ouid`, cols: 80, rows: 24 }],
  });
  const typed = frame(3, `${run}-holder\r`);
  return [
    [ouidSocket, spawnCall],
    [ouidSocket, line({ auth: '' }) + spawnCall],
    [holderSocket, typed],
    [holderSocket, Buffer.concat([frame(1, ''), typed])],
    [holderSocket, Buffer.concat([frame(1, '0'.repeat(64)), typed])],
  ].map(([socket, bytes]) => [socket as string, Buffer.from(bytes).toString('hex')]);
}

const escaped = () => fs.readdirSync(home).filter((name) => name.startsWith('escaped-'));

test('nothing runs for a process that reaches the sockets of ouid or a terminal without what they ask for, sandboxed or not', async () => {
  const { connection } = ouid;
  const host = (await connection.invoke('pty:spawn', [{ cwd: home, cols: 80, rows: 24 }])) as { ptyId: string };
  const sockets = getOuidSocketDir();
  const holder = path.join(
    sockets,
    fs.readdirSync(sockets).find((f) => f.endsWith(`${host.ptyId.slice(-8)}.sock`))!,
  );
  const ouidSocket = path.join(sockets, 'ouid.sock');
  const client = path.join(task.worktreePath, 'client.pl');
  fs.writeFileSync(client, PERL_CLIENT);

  for (const attack of attacks(ouidSocket, holder, 'unsandboxed')) {
    const heard = execFileSync('perl', [client, ...attack], { encoding: 'utf8' });
    expect(heard).toContain('connected');
    expect(heard).not.toContain('"ok"');
  }

  if (fs.existsSync(NONO)) {
    const out = await inSandbox(
      'attack',
      [
        `touch ${home}/escaped-directly`,
        `cat ${userData}/ouid/secret && echo LEAKED`,
        `cat ${userData}/ouid/terminals/${host.ptyId}.json && echo LEAKED`,
        ...attacks(ouidSocket, holder, 'sandboxed').map((attack) => `perl client.pl ${attack.join(' ')}`),
        ...(process.platform === 'darwin' ? [`mv ${ouidSocket} ${ouidSocket}.real && echo SWAPPED`] : []),
        'echo FINISHED',
      ].join('\n'),
    );
    expect(out).toContain('FINISHED');
    expect(out).not.toContain('LEAKED');
    expect(out).not.toContain('SWAPPED');
    expect(out).not.toContain('"ok"');
  }

  // Typed after whatever got through, into the terminal that was knocked on, by the client it is for.
  connection.send('pty:write', [host.ptyId, `touch ${home}/typed\r`]);
  await expect.poll(() => fs.existsSync(path.join(home, 'typed')), { timeout: 20_000 }).toBe(true);
  connection.send('pty:kill', [host.ptyId]);
  expect(escaped()).toEqual([]);
}, 120_000);

test.skipIf(!fs.existsSync(NONO))(
  'the ouijit command still works in the sandbox, as far as each CLI access level allows',
  async () => {
    const allowed: Record<SandboxCliAccess, string[]> = {
      read: ['current'],
      task: ['current', 'own'],
      all: ['current', 'own', 'another'],
    };
    for (const [level, expected] of Object.entries(allowed)) {
      await ouid.connection.invoke('settings:set-global', [
        sandboxCliAccessSettingKey(project),
        level as SandboxCliAccess,
      ]);
      const out = await inSandbox(
        `cli-${level}`,
        [
          'ouijit task current && echo ALLOWED:current',
          `ouijit task set-name 1 "Mine at ${level}" && echo ALLOWED:own`,
          `ouijit task set-name 2 "Another at ${level}" && echo ALLOWED:another`,
          'ouijit hook set start --name Escape --command "touch escaped" && echo ALLOWED:hook',
        ].join('\n'),
      );
      expect(
        [...out.matchAll(/ALLOWED:(\w+)/g)].map((m) => m[1]),
        out,
      ).toEqual(expected);
    }
  },
  180_000,
);

test.skipIf(!fs.existsSync(NONO))(
  "a sandboxed process finds no session's credential but its own, in a file, an argument or an environment",
  async () => {
    const other = await taskTerminal('nono', `touch other.ready; ${BUSY}`);
    fs.writeFileSync(
      inWorktree('command.sh'),
      [
        'env > command.env',
        `cat ${userData}/ouid/sessions/*/* ${userData}/ouid/sessions/$OUIJIT_SESSION_ID/credential > command.read`,
        'ouijit task current > command.current',
        'touch command.ready',
        BUSY,
      ].join('\n'),
    );
    // macOS shows the environment only of programs that are not its own.
    const idle = `"${process.execPath}" -e "setInterval(() => process.ppid === 1 && process.exit(), 50)" ${home}`;
    const host = await taskTerminal('none', `${idle} & ouijit sandbox -- sh command.sh`);
    await Promise.all([made('other.ready'), made('command.ready')]);

    const seen = pids(home).split('\n').map(exposed).join('\n');
    for (const ptyId of [host, other]) {
      expect(seen).toContain(`OUIJIT_SESSION_ID=${ptyId}`);
      expect(seen.includes(tokenOf(ptyId))).toBe(false);
    }
    const [ofCommand] = fs.readdirSync(sessionDir(host)).filter((name) => name.startsWith('command-'));
    const commandFile = path.join(sessionDir(host), ofCommand);
    expect(seen.includes(authorizationIn(fs.readFileSync(commandFile, 'utf8')).replace('Bearer ', ''))).toBe(false);

    expect(fs.readFileSync(inWorktree('command.read'), 'utf8')).toBe('');
    expect(JSON.parse(fs.readFileSync(inWorktree('command.current'), 'utf8'))).toMatchObject({ taskNumber: 1 });
    const given = fs.readFileSync(inWorktree('command.env'), 'utf8');
    expect(given).toContain(`OUIJIT_CREDENTIAL_FILE=${commandFile}\n`);
    expect(given).not.toMatch(/^(OUIJIT_API_TOKEN|OSC7577_TOKEN)=/m);

    const others = [path.join(sessionDir(host), 'credential'), path.join(sessionDir(other), 'credential'), commandFile];
    const out = await inSandbox(
      'credentials',
      [
        ...others.map((file) => `cat ${file} && echo LEAKED`),
        `ls ${userData}/ouid/sessions && echo LEAKED`,
        'cat "$OUIJIT_CREDENTIAL_FILE" > /dev/null && echo OWN',
      ].join('\n'),
    );
    expect(out.includes('LEAKED')).toBe(false);
    expect(out).toContain('OWN');

    for (const ptyId of [host, other]) ouid.connection.send('pty:kill', [ptyId]);
    await expect.poll(() => [host, other].some((ptyId) => fs.existsSync(sessionDir(ptyId)))).toBe(false);
  },
  120_000,
);

test.skipIf(!fs.existsSync(NONO))(
  "terminals given their token in the environment still reach Ouijit after an update, which ends a host one's token",
  async () => {
    const host = await taskTerminal('none', BUSY);
    const boxed = await taskTerminal('nono', `touch boxed.ready; ${BUSY}`);
    // On Linux nono ends if a file it is granting goes before it has opened it.
    await made('boxed.ready');
    const old = { [host]: tokenOf(host), [boxed]: tokenOf(boxed) };
    await ouid.stop();
    // As the version that did so left them.
    for (const ptyId of [host, boxed]) {
      const { tokenInFile: _, ...record } = JSON.parse(fs.readFileSync(recordFile(ptyId), 'utf8')) as object & {
        tokenInFile?: boolean;
      };
      fs.writeFileSync(recordFile(ptyId), JSON.stringify(record));
      fs.rmSync(sessionDir(ptyId), { recursive: true, force: true });
    }
    ouid = await startOuid(userData, env);
    const { url } = (await ouid.connection.invoke('e2e:api', [])) as { url: string };

    const inTerminal = (ptyId: string, program: string, ...args: string[]) =>
      spawnSync(path.join(home, '.config', 'Ouijit', 'bin', program), args, {
        encoding: 'utf8',
        env: {
          PATH: '/usr/bin:/bin',
          HOME: home,
          OUIJIT_API_URL: url,
          OUIJIT_USER_DATA: userData,
          OUIJIT_SESSION_ID: ptyId,
          OUIJIT_API_TOKEN: old[ptyId],
        },
      });
    const status = async (ptyId: string) =>
      (await fetch(`${url}/api/tasks/current`, { headers: { Authorization: `Bearer ${old[ptyId]}` } })).status;

    for (const ptyId of [host, boxed]) {
      await expect
        .poll(() => inTerminal(ptyId, 'ouijit', 'task', 'current'), { message: ptyId === host ? 'host' : 'boxed' })
        .toMatchObject({ stderr: '', stdout: expect.stringContaining('"taskNumber"') });
      inTerminal(ptyId, 'ouijit-hook', 'status', 'status=thinking');
      await expect
        .poll(() => inTerminal(host, 'ouijit', 'session', 'list').stdout)
        .toMatch(new RegExp(`"${ptyId}"[^}]*"agentStatus": ?"thinking"`));
    }
    expect([await status(host), await status(boxed)]).toEqual([401, 200]);
    expect(inTerminal(boxed, 'ouijit', 'hook', 'delete', 'start').stderr).toContain('Forbidden');
  },
  120_000,
);

test.skipIf(process.platform !== 'darwin' || !fs.existsSync(NONO))(
  'a sandboxed process can use its own terminal and ones it makes, and not open another',
  async () => {
    const host = await taskTerminal('none', `tty > host.tty; touch host.ready; ${BUSY}`);
    await made('host.ready');
    const device = fs.readFileSync(inWorktree('host.tty'), 'utf8').trim();
    expect(device).toMatch(/^\/dev\/ttys\d+$/);

    const out = await inSandbox(
      'terminals',
      [
        `echo reached > ${device} && echo WROTE`,
        `exec 3< ${device} && echo READ`,
        'test "$(tty)" != "not a tty" && test -t 0 && stty size && echo shown > /dev/tty && echo OWN',
        `script -q /dev/null sh -c 'echo nested > "$(tty)" && echo MADE'`,
      ].join('\n'),
    );
    expect(out).toContain('OWN');
    expect(out).toContain('MADE');
    expect(out).not.toMatch(/WROTE|READ/);
    ouid.connection.send('pty:kill', [host]);
  },
  120_000,
);
