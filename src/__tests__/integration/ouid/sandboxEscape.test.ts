import { execFileSync, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { pids, shutDown, startOuid, type OuidProcess } from './ouidProcess';
import { sandboxCliAccessSettingKey, type SandboxCliAccess } from '../../../sandbox/types';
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

let ouid: OuidProcess;
let task: { taskNumber: number; worktreePath: string };

beforeAll(async () => {
  fs.mkdirSync(project);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: project });
  git('init', '-q', '-b', 'main');
  git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init');
  ouid = await startOuid(userData, {
    HOME: home,
    SHELL: '/bin/bash',
    XDG_CONFIG_HOME: path.join(home, '.config'),
    XDG_STATE_HOME: path.join(home, '.local', 'state'),
  });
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
  if (ouid) await shutDown(ouid);
  // A closed terminal's nono writes its own state here until it has gone.
  await vi.waitFor(() => expect(pids(home)).toBe(''), { timeout: 8000, interval: 50 });
  fs.rmSync(home, { recursive: true, force: true });
});

/** Run a script in the task's terminal, under Ouijit's sandbox, and return what it printed. */
async function inSandbox(name: string, script: string): Promise<string> {
  const at = (ext: string) => path.join(task.worktreePath, `${name}.${ext}`);
  fs.writeFileSync(at('sh'), script);
  const ptyId = await taskTerminal('nono', `sh ${name}.sh > ${name}.out 2>&1; touch ${name}.done`);
  try {
    await expect.poll(() => fs.existsSync(at('done')), { timeout: 60_000 }).toBe(true);
  } finally {
    ouid.connection.send('pty:kill', [ptyId]);
  }
  return fs.readFileSync(at('out'), 'utf8');
}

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

/** A process's arguments and environment: on macOS, any other may read them, a sandboxed one included. */
function exposed(pid: string): string {
  if (process.platform === 'darwin')
    return spawnSync('ps', ['-Eww', '-o', 'command=', '-p', pid], { encoding: 'utf8' }).stdout;
  return spawnSync('cat', [`/proc/${pid}/cmdline`, `/proc/${pid}/environ`], { encoding: 'utf8' }).stdout;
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
  "a sandboxed process can use its own key and terminal, and reach no other session's",
  async () => {
    const at = (name: string) => path.join(task.worktreePath, name);
    const tokens = path.join(userData, 'ouid', 'tokens');
    const before = fs.existsSync(tokens) ? fs.readdirSync(tokens) : [];
    fs.mkdirSync(at('bin'));
    fs.writeFileSync(at('bin/curl'), `#!/bin/sh\necho "$@" > ${at('curl.args')}\n`, { mode: 0o755 });
    // nono leaves what it runs going once its terminal closes, so each ends by itself.
    const busy = (name: string) => `touch ${name}.ready; until [ -e finish ]; do sleep 0.1; done`;
    // macOS shows the environment only of programs that are not its own.
    const node = `"${process.execPath}" -e "setInterval(() => fs.existsSync('finish') && process.exit(), 50)" ${home}`;
    const host = await taskTerminal(
      'none',
      `tty > host.tty; PATH="$PWD/bin:$PATH" ouijit-hook status status=ready; ${node} & ouijit sandbox -- sh -c '${busy('command')}'`,
    );
    const other = await taskTerminal('nono', `${node} & ${busy('other')}`);
    try {
      for (const name of ['command.ready', 'other.ready', 'curl.args'])
        await expect.poll(() => fs.existsSync(at(name)), { message: name, timeout: 60_000 }).toBe(true);

      const files = fs.readdirSync(tokens).filter((name) => !before.includes(name));
      expect(files).toHaveLength(3);
      const seen = [...pids(home).split('\n').map(exposed), fs.readFileSync(at('curl.args'), 'utf8')].join('\n');
      for (const ptyId of [host, other]) expect(seen).toContain(`OUIJIT_SESSION_ID=${ptyId}`);
      for (const name of files) expect(seen.includes(fs.readFileSync(path.join(tokens, name), 'utf8'))).toBe(false);

      const device = fs.readFileSync(at('host.tty'), 'utf8').trim();
      const out = await inSandbox(
        'keys',
        [
          ...files.map((name) => `cat ${path.join(tokens, name)} > /dev/null && echo REACHED`),
          `ls ${tokens} && echo REACHED`,
          // Linux has no way to deny it.
          ...(process.platform === 'darwin' ? [`: > ${device} && echo REACHED`, `: < ${device} && echo REACHED`] : []),
          'ouijit task current > /dev/null && echo KEY',
          'test -t 0 && : > /dev/tty && echo TERMINAL',
          ...(process.platform === 'darwin'
            ? [`script -q /dev/null sh -c ': > "$(tty)" && echo MADE'`]
            : ['echo MADE']),
        ].join('\n'),
      );
      expect(out).not.toContain('REACHED');
      for (const own of ['KEY', 'TERMINAL', 'MADE']) expect(out).toContain(own);
    } finally {
      fs.writeFileSync(at('finish'), '');
      for (const ptyId of [host, other]) ouid.connection.send('pty:kill', [ptyId]);
    }
  },
  120_000,
);
