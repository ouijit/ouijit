import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { shutDown, startOuid, type OuidProcess } from './ouidProcess';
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
  // Under /tmp rather than in `home`. A holder still ending a sandbox as ouid went ends once its socket is gone.
  fs.rmSync(getOuidSocketDir(), { recursive: true, force: true });
  fs.rmSync(home, { recursive: true, force: true });
});

/** Run a script in the task's terminal, under Ouijit's sandbox, and return what it printed. */
async function inSandbox(name: string, script: string): Promise<string> {
  const at = (ext: string) => path.join(task.worktreePath, `${name}.${ext}`);
  fs.writeFileSync(at('sh'), script);
  const spawned = (await ouid.connection.invoke('pty:spawn', [
    {
      cwd: task.worktreePath,
      projectPath: project,
      worktreePath: task.worktreePath,
      taskId: task.taskNumber,
      sandbox: 'nono',
      command: `sh ${name}.sh > ${name}.out 2>&1; touch ${name}.done`,
      cols: 80,
      rows: 24,
    },
  ])) as { success: boolean; ptyId: string };
  expect(spawned).toMatchObject({ success: true });
  try {
    await expect.poll(() => fs.existsSync(at('done')), { timeout: 60_000 }).toBe(true);
  } finally {
    ouid.connection.send('pty:kill', [spawned.ptyId]);
  }
  return fs.readFileSync(at('out'), 'utf8');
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
