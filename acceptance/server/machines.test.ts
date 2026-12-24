import { execFileSync, execSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as net from 'node:net';
import type { AddressInfo } from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createWorld, startOuid, type CliOptions, type Ouid } from '../harness/ouid';
import { cassettes } from '../harness/recorded';
import { machine as machineOf, until, type MachineInfo } from './machine';
import { output, pids, signalAll, spawnTerminal } from './terminal';

interface ChatNode {
  id: string;
  kind: string;
  text?: string;
  wake?: unknown;
  status?: string;
}
interface ChatSnapshot {
  info: { id: string; status: string; projectPath: string };
  nodes: ChatNode[];
}
interface OverviewPart {
  host: string;
  name: string;
  state: string;
  chats: Array<{ id: string }>;
  tasks: Array<{ key: string; name: string; status: string }>;
  follows: Array<{ subject: string; chat: string }>;
}
interface CloneJob {
  projectPath: string;
  status: string;
  noAccess?: boolean;
}

// ssh, stood in for by a script that runs the command here under a home of
// its own per host. `bare` cannot linger. `locked` refuses a key until a login
// has made the shared connection, and is reached as `me@locked:2222`. A
// forwarded agent arrives as SSH_AUTH_SOCK. `devbox` has no gh signed in and
// reaches GitHub through the stand-in below; its login shell sets the
// terminal's title, leaving a line unended before any command's output. A host
// listed in `down` refuses every connection, and `rekeyed` answers with a host
// key other than the one known for it.
const world = createWorld();
const root = world.root;
const remoteHome = path.join(root, 'remote-home');
const bareHome = path.join(root, 'bare-home');
const lockedHome = path.join(root, 'locked-home');
const devHome = path.join(root, 'dev-home');
const oldlibcHome = path.join(root, 'oldlibc-home');
const fakeSsh = path.join(root, 'ssh');
const sshDown = path.join(root, 'down');
const sshLog = path.join(root, 'ssh.log');
const agentSocket = path.join(root, 'agent.sock');
const nodeDir = path.dirname(process.execPath);
for (const home of [remoteHome, bareHome, lockedHome, devHome, oldlibcHome]) fs.mkdirSync(home);
fs.mkdirSync(path.join(oldlibcHome, 'bin'));
fs.writeFileSync(
  path.join(oldlibcHome, 'bin', 'getconf'),
  '#!/bin/sh\n[ "$1" = GNU_LIBC_VERSION ] && echo "glibc 2.31"\n',
  { mode: 0o755 },
);
// GitHub, stood in for over SSH by a script that serves the repos under
// `github/` to a connection with an agent, and refuses one without, as GitHub
// does with no key it knows. Over HTTPS, as for anyone signed out, the private
// repos are not there.
const githubRepos = path.join(root, 'github');
const githubBin = path.join(root, 'github-bin');
fs.mkdirSync(githubBin);
fs.mkdirSync(path.join(root, 'github-anonymous'));
fs.writeFileSync(
  path.join(githubBin, 'ssh'),
  `#!/bin/sh
for last; do :; done
[ -S "$SSH_AUTH_SOCK" ] || { echo "git@github.com: Permission denied (publickey)." >&2; exit 255; }
eval "set -- $last"
exec git upload-pack "${githubRepos}/$2"
`,
  { mode: 0o755 },
);
// A Claude Code there that is signed in once `.signed-in` is in its home.
const devBin = path.join(devHome, 'bin');
fs.mkdirSync(devBin, { recursive: true });
fs.writeFileSync(
  path.join(devBin, 'claude'),
  `#!/bin/sh
case "$1" in
  --version) echo "2.1.400 (Claude Code)" ;;
  auth) if [ -e "$HOME/.signed-in" ]; then echo '{"loggedIn":true}'; else echo '{"loggedIn":false}'; exit 1; fi ;;
esac
`,
  { mode: 0o755 },
);
// Ahead of the system's ssh in the login PATH that the server there takes up.
fs.writeFileSync(path.join(devHome, '.profile'), `PATH="${githubBin}:${devBin}:$PATH"; export PATH\n`);
fs.writeFileSync(
  path.join(devHome, '.gitconfig'),
  `[url "${path.join(root, 'github-anonymous')}/"]\n\tinsteadOf = https://github.com/\n`,
);
// Each machine's systemd user manager: none to run a unit, and one that notes what it is asked to enable.
const managerBin = path.join(root, 'manager-bin');
const managerLog = path.join(root, 'systemctl.log');
fs.mkdirSync(managerBin);
fs.writeFileSync(path.join(managerBin, 'systemd-run'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
fs.writeFileSync(
  path.join(managerBin, 'systemctl'),
  `#!/bin/sh\necho "$*" >> '${managerLog}'\n[ "$2" = start ] && exit 1\nexit 0\n`,
  { mode: 0o755 },
);
fs.mkdirSync(path.join(bareHome, 'bin'));
fs.writeFileSync(
  path.join(bareHome, 'bin', 'loginctl'),
  '#!/bin/sh\ncase "$1" in show-user) echo no ;; *) exit 1 ;; esac\n',
  { mode: 0o755 },
);
fs.writeFileSync(
  fakeSsh,
  `#!/bin/sh
echo "$*" >> "$FAKE_SSH_LOG"
control= master= forward=
while [ $# -gt 1 ]; do
  case "$1" in
    -S) control="$2"; shift 2 ;;
    -o) [ "$2" = ControlMaster=auto ] && master=1; shift 2 ;;
    -p|-O) shift 2 ;;
    -A) forward=1; shift ;;
    -T) shift ;;
    *) break ;;
  esac
done
host="$1"
shift
if grep -qx "$host" "$FAKE_SSH_DOWN" 2>/dev/null; then echo "ssh: connect to host $host port 2222: Connection refused" >&2; exit 255; fi
home="$FAKE_REMOTE_HOME"
PATH="${managerBin}:$PATH"
case "$host" in
  bare) home="$FAKE_BARE_HOME"; PATH="$FAKE_BARE_HOME/bin:${managerBin}:${nodeDir}:/usr/bin:/bin" ;;
  devbox) home="$FAKE_DEV_HOME"; export SHELL=/bin/sh; unset GH_TOKEN GITHUB_TOKEN XDG_CONFIG_HOME OUIJIT_E2E_STUB_AGENTS; printf '\\033]0;devbox\\007' ;;
  oldlibc) home="${oldlibcHome}"; PATH="${oldlibcHome}/bin:$PATH" ;;
  rekeyed)
    echo "@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@" >&2
    echo "@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @" >&2
    echo "@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@" >&2
    echo "Host key for rekeyed has changed and you have requested strict checking." >&2
    echo "Host key verification failed." >&2
    exit 255 ;;
  *locked)
    if [ -n "$master" ]; then : > "$control"; exit 0; fi
    [ -e "$control" ] || { echo "$host: Permission denied (publickey)." >&2; exit 255; }
    home="$FAKE_LOCKED_HOME" ;;
esac
unset LINEAR_API_KEY SSH_AUTH_SOCK OUIJIT_E2E_CHAT
[ "$host" = standin ] && [ -n "$FAKE_REMOTE_CHAT" ] && export OUIJIT_E2E_CHAT="$FAKE_REMOTE_CHAT"
[ -n "$forward" ] && export SSH_AUTH_SOCK="$FAKE_AGENT"
cd "$home" && HOME="$home" exec /bin/sh -c "$1"
`,
  { mode: 0o755 },
);
fs.mkdirSync(path.join(world.home, '.ssh'));
fs.writeFileSync(
  path.join(world.home, '.ssh', 'config'),
  'Host standin\n  HostName localhost\nHost bare\n  User builder\nHost *\n  Port 2200\n  ServerAliveInterval 30\n',
);
const agent = net.createServer((socket) => socket.end());

// Linear, stood in for by a server that says who a key belongs to.
const keysSeen: string[] = [];
const linear = http.createServer((req, res) => {
  keysSeen.push(String(req.headers.authorization));
  res.setHeader('content-type', 'application/json');
  res.end(
    JSON.stringify({
      data: { viewer: { id: 'u1', name: 'Ada', displayName: 'ada' }, organization: { id: 'o1', name: 'Acme' } },
    }),
  );
});

let local: Ouid;
const machine = (host: string) => machineOf(() => local, host);

function localEnv(): Record<string, string> {
  return {
    OUIJIT_SSH: fakeSsh,
    FAKE_REMOTE_HOME: remoteHome,
    FAKE_BARE_HOME: bareHome,
    FAKE_LOCKED_HOME: lockedHome,
    FAKE_DEV_HOME: devHome,
    FAKE_SSH_LOG: sshLog,
    FAKE_SSH_DOWN: sshDown,
    FAKE_AGENT: agentSocket,
    LINEAR_API_KEY: 'lin_api_kept_here',
    OUIJIT_LINEAR_API_URL: `http://127.0.0.1:${(linear.address() as AddressInfo).port}`,
    // Chat here replays a recorded agent that only starts, and standin's chats one that asks to write a file.
    OUIJIT_E2E_CHAT: path.join(cassettes, 'claude-owned'),
    // The recorded agents' stand-in claude is on the PATH the server starts with, which the login shell's would replace.
    OUIJIT_E2E_STUB_AGENTS: '1',
    FAKE_REMOTE_CHAT: path.join(cassettes, 'claude'),
  };
}

beforeAll(async () => {
  await new Promise<void>((resolve) => linear.listen(0, '127.0.0.1', resolve));
  await new Promise<void>((resolve) => agent.listen(agentSocket, resolve));
  local = await startOuid(world, { env: localEnv() });
}, 60_000);

afterAll(async () => {
  for (const host of ['standin', 'bare', 'me@locked:2222', 'devbox']) {
    await local?.call('machines:set-enabled', host, false).catch(() => undefined);
  }
  await local?.shutDown();
  linear.close();
  agent.close();
  // The servers there outlive the bridge, as they would on a real machine.
  await Promise.all([remoteHome, bareHome, lockedHome, devHome].map(stopRemote));
  for (const home of [remoteHome, bareHome, lockedHome, devHome]) signalAll(`${home}/`, 'KILL');
}, 60_000);

const sshLogged = () => (fs.existsSync(sshLog) ? fs.readFileSync(sshLog, 'utf8') : '');

async function cli<T = unknown>(args: string[], options: CliOptions = {}): Promise<T> {
  return local.run<T>(args, options);
}

async function refusal(args: string[], options: CliOptions = {}): Promise<string> {
  const result = await local.cli(args, options);
  expect(result.code, `ouijit ${args.join(' ')} succeeded: ${result.stdout}`).not.toBe(0);
  return result.stderr + result.stdout;
}

const git = (cwd: string) =>
  execSync('git init -q && git -c user.email=t@t -c user.name=t commit -q --allow-empty -m init', { cwd });

async function stopRemote(home: string): Promise<void> {
  const pattern = `${home}/.ouijit/ouid/ouid`;
  const running = pids(pattern).split('\n').filter(Boolean);
  signalAll(pattern, 'TERM');
  // The machine's connection may start the next one before this looks, so it waits for these to go.
  await until(
    async () => pids(pattern).split('\n'),
    (now) => !running.some((pid) => now.includes(pid)),
    'the server there never stopped',
  );
}

/** Let go of a machine, change what is on it while nothing is connected, and turn it back on. */
async function offline(host: string, home: string, change: () => void): Promise<void> {
  await local.call('machines:set-enabled', host, false);
  await stopRemote(home);
  change();
  await local.call('machines:set-enabled', host, true);
}

const activeSessions = () => local.call<Array<{ ptyId: string; projectPath: string }>>('pty:get-active-sessions');
const projectPaths = async () => (await local.call<Array<{ path: string }>>('get-projects')).map((p) => p.path);

interface ChatWithStandin {
  there: string;
  chatId: string;
  /** As Chat, on the host. */
  chat: <T = unknown>(...args: string[]) => Promise<T>;
  told: (needle: string) => Promise<unknown>;
  /** Stopped, so the next thing it is told starts it again: a replayed turn never finishes. */
  freshChat: () => Promise<void>;
}

let standinChat: Promise<ChatWithStandin> | null = null;

function chatWithStandin(): Promise<ChatWithStandin> {
  standinChat ??= (async () => {
    await local.call('machines:set-enabled', 'standin', true);
    await local.call('machines:connect', 'standin');
    if ((await machine('standin')())?.status === 'needs_install') await local.call('machines:install', 'standin');
    await until(machine('standin'), (m) => m?.status === 'connected', 'never connected');
    const repo = path.join(remoteHome, 'followed');
    fs.mkdirSync(repo);
    git(repo);
    const there = `ssh://standin${repo}`;
    expect(await local.call('add-project', there)).toMatchObject({ success: true });

    await local.call('settings:set-global', 'chat:enabled', '1');
    await local.call('settings:set-global', 'homeChat:sandbox', 'none');
    const chatId = (await local.call<ChatSnapshot>('homeChat:start')).info.id;
    const transcript = () => local.call<ChatSnapshot>('chat:snapshot', chatId);
    await until(transcript, (snapshot) => snapshot.info.status === 'idle', 'Chat never started');
    return {
      there,
      chatId,
      // A host token minted for each call: Chat's own goes when it stops, and comes back new when it starts.
      chat: (...args: string[]) => cli(args, { session: chatId }),
      told: (needle: string) =>
        until(
          transcript,
          (snapshot) =>
            snapshot.nodes.some((node) => node.kind === 'user_message' && !!node.wake && node.text?.includes(needle)),
          `Chat was never told ${needle}`,
        ),
      freshChat: () => local.call('chat:stop', chatId),
    };
  })();
  return standinChat;
}

describe('another machine', () => {
  test('installs the server there only when asked, and its projects and terminals join this one, each call going to the machine it is about', async () => {
    const me = os.userInfo().username;
    expect(await local.call('machines:ssh-hosts')).toEqual([
      { host: 'standin', target: `${me}@localhost:2200` },
      { host: 'bare', target: 'builder@bare:2200' },
    ]);
    expect(await local.call('machines:list')).toEqual([]);
    const standin = machine('standin');
    const installed = path.join(remoteHome, '.ouijit');

    await local.call('machines:set-enabled', 'standin', true);
    await until(standin, (m) => m?.status === 'needs_install', 'standin was never dialed');
    expect(await standin()).toMatchObject({ enabled: true, installs: expect.stringContaining('~/.ouijit/ouid') });
    expect(fs.existsSync(installed)).toBe(false);
    await local.call('machines:install', 'standin');
    expect(await standin()).toMatchObject({ status: 'connected', version: 'dev' });
    expect(fs.existsSync(path.join(installed, 'ouid', 'ouid'))).toBe(true);
    expect(sshLogged()).toContain('-o ControlMaster=no -o BatchMode=yes');

    const repo = path.join(remoteHome, 'proj');
    fs.mkdirSync(repo);
    git(repo);
    const remoteRepo = `ssh://standin${repo}`;
    expect(await local.call('add-project', remoteRepo)).toMatchObject({ success: true });
    expect(await projectPaths()).toContain(remoteRepo);

    const linearThere = await local.call('linear:connection', remoteRepo, true);
    expect(linearThere).toMatchObject({ connected: true, storage: 'relayed', viewer: { name: 'Ada' } });
    expect(linearThere).not.toHaveProperty('masked');
    expect(keysSeen).toEqual(['lin_api_kept_here']);

    const spawned = await spawnTerminal(local, remoteRepo);
    expect(spawned).toMatchObject({ success: true });
    const printed = output(local, spawned.ptyId);
    local.send('pty:write', spawned.ptyId, 'echo "on $HOME"\r');
    await printed.waitFor(`on ${remoteHome}`);
    expect(await activeSessions()).toContainEqual(
      expect.objectContaining({ ptyId: spawned.ptyId, projectPath: remoteRepo }),
    );

    expect(await cli(['session', 'list'])).toContainEqual(
      expect.objectContaining({ sessionId: spawned.ptyId, projectPath: remoteRepo }),
    );
    expect(await cli(['task', 'create', 'On the machine', '--project', remoteRepo])).toMatchObject({ success: true });
    expect(await cli(['task', 'list', '--project', remoteRepo])).toContainEqual(
      expect.objectContaining({ name: 'On the machine' }),
    );

    local.send('pty:kill', spawned.ptyId);
    await until(
      activeSessions,
      (live) => !live.some((s) => s.ptyId === spawned.ptyId),
      'the terminal there never ended',
    );
    await until(
      async () => pids(spawned.ptyId.split('-').pop()!),
      (found) => found === '',
      'its process outlived it',
    );

    await local.call('machines:set-option', 'standin', 'forwardAgent', true);
    await until(
      async () => sshLogged(),
      (log) => log.includes(' -A -T standin'),
      'never dialed with the agent',
    );
    await until(standin, (m) => m?.status === 'connected', 'never came back with the agent');
    const withAgent = await spawnTerminal(local, remoteRepo);
    const agentPrinted = output(local, withAgent.ptyId);
    local.send(
      'pty:write',
      withAgent.ptyId,
      'echo "agent=[$SSH_AUTH_SOCK]"; echo "to=[$(readlink "$SSH_AUTH_SOCK")]"\r',
    );
    await agentPrinted.waitFor(`to=[${agentSocket}]`);
    const stable = /agent=\[([^\]]+)\]/.exec(agentPrinted.text())?.[1];
    expect(stable).toBeTruthy();
    expect(stable).not.toBe(agentSocket);
    local.send('pty:kill', withAgent.ptyId);

    const projectsBefore = await local.call('get-projects');
    await offline('standin', remoteHome, () => fs.rmSync(path.join(installed, 'data'), { recursive: true }));
    const rebuilt = await until(standin, (m) => m?.status === 'rebuilt', 'standin was never dialed');
    expect(await local.call('get-projects')).toEqual(projectsBefore);
    expect(rebuilt).toMatchObject({ status: 'rebuilt', identity: { was: expect.stringMatching(/^\w{4}·\w{4}$/) } });
    expect(rebuilt!.identity!.now).not.toBe(rebuilt!.identity!.was);
    await local.call('machines:trust', 'standin');
    expect(await standin()).toMatchObject({ status: 'connected' });

    const versionFile = path.join(installed, 'ouid', 'version');
    await offline('standin', remoteHome, () => fs.writeFileSync(versionFile, '0.0.0-alpha'));
    await local.call('machines:connect', 'standin');
    expect(await standin()).toMatchObject({
      status: 'connected',
      version: '0.0.0-alpha',
      update: { from: '0.0.0-alpha', to: 'dev' },
    });
    expect(fs.readFileSync(versionFile, 'utf8')).toBe('0.0.0-alpha');
    await local.call('machines:install', 'standin');
    const updated = await until(
      standin,
      (m) => m?.status === 'connected' && m.version === 'dev',
      'never came back updated',
    );
    expect(updated!.update).toBeUndefined();

    await offline('standin', remoteHome, () => fs.writeFileSync(versionFile, '99.0.0'));
    await local.call('machines:connect', 'standin');
    const newer = await standin();
    expect(newer).toMatchObject({ status: 'connected', version: '99.0.0' });
    expect(newer!.update).toBeUndefined();
    await local.call('machines:install', 'standin');
    expect(fs.readFileSync(versionFile, 'utf8')).toBe('99.0.0');

    await local.call('machines:set-enabled', 'standin', false);
    const listed = await local.cli<unknown[]>(['task', 'list', '--project', remoteRepo]);
    expect(listed.code === 0 ? listed.json : []).not.toContainEqual(
      expect.objectContaining({ name: 'On the machine' }),
    );
  }, 240_000);

  test('a machine whose user cannot linger says how to keep agents past logout, puts the CLI on its terminals’ PATH, and starts at login when asked', async () => {
    const bare = machine('bare');
    await local.call('machines:set-enabled', 'bare', true);
    await local.call('machines:install', 'bare');
    expect(await bare()).toMatchObject({
      status: 'connected',
      linger: `sudo loginctl enable-linger ${os.userInfo().username}`,
    });

    const repo = path.join(bareHome, 'proj');
    fs.mkdirSync(repo);
    execSync('git init -q', { cwd: repo });
    const there = `ssh://bare${repo}`;
    expect(await local.call('add-project', there)).toMatchObject({ success: true });
    const spawned = await spawnTerminal(local, there);
    const printed = output(local, spawned.ptyId);
    local.send('pty:write', spawned.ptyId, 'ouijit --help >/dev/null && echo "cli=$(command -v ouijit)"\r');
    await printed.waitFor(`cli=${path.join(bareHome, '.config', 'Ouijit', 'bin', 'ouijit')}`);
    local.send('pty:kill', spawned.ptyId);

    await local.call('machines:set-option', 'bare', 'startAtBoot', true);
    if (process.platform === 'darwin') {
      const plist = path.join(bareHome, 'Library', 'LaunchAgents', 'com.ouijit.ouid.remote.plist');
      expect(fs.readFileSync(plist, 'utf8')).toMatch(/<key>RunAtLoad<\/key>\s*<true\/>/);
      expect(fs.readFileSync(plist, 'utf8')).toContain(path.join(bareHome, '.ouijit', 'ouid', 'ouid'));
      await local.call('machines:set-option', 'bare', 'startAtBoot', false);
      expect(fs.existsSync(plist)).toBe(false);
    } else {
      const unit = path.join(bareHome, '.config', 'systemd', 'user', 'ouijit-ouid.service');
      expect(fs.readFileSync(unit, 'utf8')).toContain('ExecStart=%h/.ouijit/ouid/ouid');
      expect(fs.readFileSync(managerLog, 'utf8')).toContain('--user enable ouijit-ouid.service');
      await local.call('machines:set-option', 'bare', 'startAtBoot', false);
      expect(fs.existsSync(unit)).toBe(false);
      expect(fs.readFileSync(managerLog, 'utf8')).toContain('--user disable ouijit-ouid.service');
    }
  }, 120_000);

  test('a machine is saved only once its server answers: a login it needs or a system it cannot run on is said so, cancelling keeps nothing, and removing it deletes what was installed', async () => {
    await expect(local.call('machines:add', '-oProxyCommand=touch x')).rejects.toThrow(/Enter a host/);
    const host = 'me@locked:2222';
    const locked = machine(host);
    const listed = async () => (await local.call<MachineInfo[]>('machines:list')).map((m) => m.host);

    await local.call('machines:add', host, 'lab');
    expect(await until(locked, (m) => !!m?.adding?.error, 'never failed')).toMatchObject({
      name: 'lab',
      target: host,
      added: false,
      adding: { error: { reason: "Needs login: ssh couldn't log in with your keys.", login: true } },
    });
    expect(sshLogged()).toContain('-p 2222 me@locked');
    await local.call('machines:cancel-add', host);
    expect(await listed()).not.toContain(host);

    await local.call('machines:add', host, 'lab');
    await until(locked, (m) => !!m?.adding?.error, 'never failed again');
    const { command, cwd } = await local.call<{ command: string; cwd: string }>('machines:login-command', host);
    expect(command).toContain('ControlMaster=auto');
    execSync(command, { cwd, env: { ...process.env, FAKE_SSH_LOG: sshLog } });
    // Used at once, well inside the two minutes a failed login waits.
    const consent = await until(locked, (m) => !!m?.adding?.consent, 'the login was not used at once');
    expect(consent!.adding!.consent!.map((row) => row.where)).toContain('~/.ouijit/ouid/ouid');
    expect(fs.existsSync(path.join(lockedHome, '.ouijit'))).toBe(false);
    expect(consent!.added).toBe(false);

    await local.call('machines:install', host);
    const added = await until(locked, (m) => m?.status === 'connected', 'never connected');
    expect(added).toMatchObject({ name: 'lab', added: true });
    expect(added!.adding).toBeUndefined();

    // Turned off, it is connected to again to be uninstalled.
    await local.call('machines:set-enabled', host, false);
    expect(await local.call('machines:remove', host)).toMatchObject({ removed: true, uninstalled: true });
    expect(await listed()).not.toContain(host);
    expect(fs.existsSync(path.join(lockedHome, '.ouijit'))).toBe(false);

    await local.call('machines:add', 'rekeyed');
    expect((await until(machine('rekeyed'), (m) => !!m?.adding?.error, 'rekeyed never failed'))!.adding).toMatchObject({
      error: { reason: 'Needs login: its host key has changed.', login: true },
    });
    await local.call('machines:cancel-add', 'rekeyed');
    await local.call('machines:add', 'oldlibc');
    expect((await until(machine('oldlibc'), (m) => !!m?.adding?.error, 'oldlibc never failed'))!.adding).toMatchObject({
      error: { reason: 'It has glibc 2.31; Ouijit needs 2.34 or newer', login: false },
    });
    await local.call('machines:cancel-add', 'oldlibc');
    expect(fs.readdirSync(oldlibcHome)).toEqual(['bin']);
    expect(await listed()).not.toContain('oldlibc');
  }, 90_000);

  test('the CLI does what Settings → Machines does, installing only when told to, and only from a host terminal', async () => {
    const machineCli = <T = MachineInfo>(...args: string[]) => cli<T>(['machine', ...args]);
    const host = 'cli@locked:2222';
    const listed = async () => (await machineCli<MachineInfo[]>('list')).find((m) => m.host === host);

    expect(await machineCli('hosts')).toContainEqual({ host: 'bare', target: 'builder@bare:2200' });

    expect(await machineCli('add', host, '--name', 'desk')).toMatchObject({
      name: 'desk',
      added: false,
      adding: { error: { login: true } },
    });
    await machineCli('cancel', 'desk');
    expect(await listed()).toBeUndefined();

    await machineCli('add', host, '--name', 'desk');
    const { command, cwd } = await machineCli<{ command: string; cwd: string }>('login', 'desk');
    execSync(command, { cwd, env: { ...process.env, FAKE_SSH_LOG: sshLog } });
    const waiting = await until(listed, (m) => !!m?.adding?.consent, 'never asked to install');
    expect(waiting!.adding!.consent!.map((row) => row.where)).toContain('~/.ouijit/ouid/ouid');
    expect(fs.existsSync(path.join(lockedHome, '.ouijit'))).toBe(false);

    await machineCli('install', 'desk');
    const added = await until(listed, (m) => m?.status === 'connected', 'never connected');
    expect(added).toMatchObject({ name: 'desk', added: true, startAtBoot: false, forwardAgent: false });
    const probed = await until(listed, (m) => !!m?.agents, 'its agents were never checked');
    expect(probed!.agents).toEqual(expect.arrayContaining([expect.objectContaining({ agent: 'claude' })]));

    expect(await machineCli('set', 'desk', '--start-at-boot', 'on', '--forward-agent', 'on')).toMatchObject({
      startAtBoot: true,
      forwardAgent: true,
    });
    expect(await refusal(['machine', 'set', 'desk', '--start-at-boot', 'maybe'])).toMatch(/Must be on or off/);
    await until(
      () => machineCli('reconnect', 'desk'),
      (m) => m.status === 'connected',
      'never reconnected',
    );
    await until(
      () => machineCli('trust', 'desk'),
      (m) => m.status === 'connected',
      'not trusted again',
    );
    expect(await machineCli('set', 'desk', '--enabled', 'off')).toMatchObject({ enabled: false });
    expect(await machineCli('set', 'desk', '--enabled', 'on')).toMatchObject({ enabled: true });
    expect(await refusal(['machine', 'reconnect', 'nowhere'])).toMatch(/No machine named nowhere/);

    expect(await refusal(['machine', 'remove', 'desk'], { session: 'pty-none', sandboxed: true })).toMatch(/Forbidden/);

    fs.writeFileSync(sshDown, 'cli@locked\n');
    await machineCli('set', 'desk', '--enabled', 'off');
    expect(await refusal(['machine', 'remove', 'desk'])).toMatch(
      /Couldn't reach desk, so nothing on it was uninstalled\. To forget it here anyway: ouijit machine remove desk --forget/,
    );
    expect(await listed()).toMatchObject({ name: 'desk', added: true });

    expect(await machineCli('remove', 'desk', '--forget')).toMatchObject({
      success: true,
      removed: host,
      uninstalled: false,
    });
    expect(await listed()).toBeUndefined();
    expect(fs.existsSync(path.join(lockedHome, '.ouijit'))).toBe(true);
    fs.rmSync(sshDown);
  }, 120_000);

  test('Chat follows a task on the machine as it does one here, and hears what happens to it there', async () => {
    const { there, chat, told, freshChat } = await chatWithStandin();

    const started = await chat<{ task: { taskNumber: number } }>(
      'task',
      'create-and-start',
      'Followed there',
      '--project',
      there,
      '--skip-hook',
    );
    const number = String(started.task.taskNumber);
    const followed = { task: started.task.taskNumber, project: there, name: 'Followed there', status: 'in_progress' };
    expect(await chat('chat', 'following')).toEqual([followed]);

    await chat('chat', 'unfollow', number, '--project', there);
    expect(await chat('chat', 'following')).toEqual([]);
    await chat('chat', 'follow', number, '--project', there);
    expect(await chat('chat', 'following')).toEqual([followed]);

    await cli(['task', 'set-status', number, 'in_review', '--project', there]);
    await told(`Followed there (T-${number} in followed) moved from In progress to In review.`);
    await freshChat();
    await local.call(
      'homeChat:wake',
      'hookFailed',
      'The review hook on Followed there failed',
      'The review hook failed',
      { projectPath: there, taskNumber: started.task.taskNumber },
    );
    await told('The review hook on Followed there failed');
    await chat('chat', 'unfollow', number, '--project', there);
  }, 120_000);

  test('Chat follows a chat on the machine, and hears of its approvals, its turns and its being cut off by a restart there', async () => {
    const { there, chatId, chat, told, freshChat } = await chatWithStandin();
    const worker = (
      await local.call<ChatSnapshot>('chat:start', {
        agent: 'claude',
        projectPath: there,
        cwd: there,
        taskId: null,
        mode: 'default',
        label: 'Worker there',
      })
    ).info.id;
    const snapshot = () => local.call<ChatSnapshot | null>('chat:snapshot', worker);
    const status = async () => (await snapshot())?.info.status;
    await until(status, (s) => s === 'idle', 'the chat there never started');

    await chat('chat', 'follow', worker);
    expect(await chat('chat', 'following')).toEqual([{ chat: worker, label: 'Worker there', status: 'idle' }]);
    const sidebar = async () =>
      (await local.call<{ following: Record<string, unknown> }>('homeChat:list')).following[chatId];
    expect(await sidebar()).toEqual([{ chat: worker, projectPath: there, label: 'Worker there' }]);
    await chat('chat', 'unfollow', worker);
    expect(await chat('chat', 'following')).toEqual([]);

    await freshChat();
    await chat('chat', 'send', worker, 'Create a file named hello.txt containing the single word hi.');
    expect(await sidebar()).toEqual([{ chat: worker, projectPath: there, label: 'Worker there' }]);
    await told(`Worker there, chat ${worker}, is waiting on an approval`);
    await freshChat();
    await stopRemote(remoteHome);
    await until(machine('standin'), (m) => m?.status === 'connected', 'never came back');
    await told(`Worker there, chat ${worker}, was cut off mid-turn when Ouijit restarted.`);

    await until(status, (s) => s === 'idle', 'the chat there never came back');
    await chat('chat', 'send', worker, 'Create a file named hello.txt containing the single word hi.');
    const isPending = (node: ChatNode) => node.kind === 'request' && node.status === 'pending';
    const pending = await until(snapshot, (s) => !!s?.nodes.some(isPending), 'never asked again');
    const request = pending!.nodes.find(isPending)!;
    await freshChat();
    await local.call('chat:answer', worker, request.id, { kind: 'option', optionId: 'allow' });
    await told(`Worker there, chat ${worker}, finished its turn.`);
  }, 180_000);

  test("the Overview shows the machine's own part live: its chats and tasks, Chat's follow across, a message each way, and Not reachable while it is gone", async () => {
    const { there, chatId, chat, freshChat } = await chatWithStandin();
    const messages: Array<{ from: string; to: string }> = [];
    local.onPush((channel, args) => {
      if (channel === 'orchestration:message') messages.push(args[0] as { from: string; to: string });
    });
    let parts: OverviewPart[] = [];
    const part = (host: string) => parts.find((p) => p.host === host);
    const look = async () => {
      parts = (await local.call<{ parts: OverviewPart[] }>('orchestration:watch', 'overview-test')).parts;
      return parts;
    };

    const started = await chat<{ task: { taskNumber: number } }>(
      'task',
      'create-and-start',
      'Seen there',
      '--project',
      there,
      '--skip-hook',
    );
    const key = `${there}#${started.task.taskNumber}`;
    const worker = (
      await local.call<ChatSnapshot>('chat:start', {
        agent: 'claude',
        projectPath: there,
        cwd: there,
        taskId: null,
        mode: 'default',
        label: 'Overview worker',
      })
    ).info.id;
    await until(
      async () => (await local.call<ChatSnapshot | null>('chat:snapshot', worker))?.info.status,
      (s) => s === 'idle',
      'the chat there never started',
    );

    await until(look, () => !!part('standin')?.chats.some((c) => c.id === worker), 'the machine never joined');
    expect(part('standin')).toMatchObject({ name: 'standin', state: 'live' });
    expect(part('standin')!.tasks.map((t) => [t.key, t.name, t.status])).toContainEqual([
      key,
      'Seen there',
      'in_progress',
    ]);
    expect(part('local')!.follows).toContainEqual({ subject: key, chat: chatId });

    await freshChat();
    await chat('chat', 'send', worker, 'Say hi.');
    await until(
      async () => messages,
      (all) => all.some((m) => m.from === chatId && m.to === worker),
      'no message went there',
    );

    fs.writeFileSync(sshDown, 'standin\n');
    await stopRemote(remoteHome);
    await until(look, () => part('standin')?.state === 'unreachable', 'never went unreachable');
    expect(part('standin')!.tasks.map((t) => t.key)).toContain(key);
    fs.rmSync(sshDown);
    await until(machine('standin'), (m) => m?.status === 'connected', 'never came back');
    await until(look, () => part('standin')?.state === 'live', 'never came back live');
    await local.call('orchestration:unwatch', 'overview-test');
    await chat('chat', 'unfollow', String(started.task.taskNumber), '--project', there);
  }, 180_000);

  test("a sandboxed Chat works on the machine's projects at its CLI access, and asks for the rest", async () => {
    const { there, chatId } = await chatWithStandin();
    await local.call('homeChat:start');
    const homeDir = (await local.call<ChatSnapshot>('chat:snapshot', chatId)).info.projectPath;
    const atAccess = async (level: string) => {
      await local.call('settings:set-global', `sandboxCliAccess:${homeDir}`, level);
      const token = await local.tokenFor(chatId);
      return {
        run: <T = unknown>(...args: string[]) => cli<T>(args, { token }),
        refused: (...args: string[]) => refusal(args, { token }),
      };
    };

    const board = await atAccess('all');
    const started = await board.run<{ task: { taskNumber: number } }>(
      'task',
      'create-and-start',
      'Started from a sandbox',
      '--project',
      there,
      '--skip-hook',
    );
    const number = String(started.task.taskNumber);
    await board.run('task', 'set-status', number, 'in_review', '--project', there, '--skip-hook');
    expect(await board.run('project', 'create', 'Sandboxed', '--machine', 'standin')).toMatchObject({
      success: true,
      projectPath: `ssh://standin${remoteHome}/Ouijit/projects/Sandboxed`,
    });
    expect(await board.refused('chat', 'open', '--project', there)).toMatch(
      /Forbidden: .*ouijit ask run .* -- ouijit chat open --project/,
    );

    const view = await atAccess('read');
    expect(await view.run('task', 'get', number, '--project', there)).toMatchObject({ status: 'in_review' });
    expect(await view.refused('project', 'create', 'Viewed', '--machine', 'standin')).toMatch(/Forbidden/);
    await view.run('chat', 'follow', number, '--project', there);
    expect(await view.run('chat', 'following')).toContainEqual(expect.objectContaining({ task: Number(number) }));
    expect(await view.refused('task', 'set-status', number, 'done', '--project', there)).toMatch(
      /Forbidden: .*ouijit ask run .* -- ouijit task set-status/,
    );
    expect(await view.run('task', 'get', number, '--project', there)).toMatchObject({ status: 'in_review' });
  }, 120_000);

  test('creates, clones and opens projects on a machine, spaces in their paths and all, the clone reaching GitHub with what that machine has', async () => {
    const devbox = machine('devbox');
    await local.call('machines:set-enabled', 'devbox', true);
    await local.call('machines:install', 'devbox');
    await until(devbox, (m) => m?.status === 'connected', 'never connected');
    const claude = async () => (await devbox())?.agents?.find((a) => a.agent === 'claude');
    await until(claude, (found) => found?.loggedIn === false, 'Claude was never found signed out');
    fs.writeFileSync(path.join(devHome, '.signed-in'), '');
    await local.call('machines:refresh-agents');
    expect(await claude()).toMatchObject({ installed: true, version: '2.1.400', loggedIn: true });

    const folder = await local.call<string>('projects:get-default-folder', 'ssh://devbox/~');
    expect(folder).toBe(`ssh://devbox${devHome}/Ouijit/projects`);
    expect(await local.call('projects:get-default-folder')).toBe(path.join(world.home, 'Ouijit', 'projects'));

    const created = `${folder}/My Widget`;
    expect(await local.call('create-project', { name: 'My Widget', parentDir: folder })).toEqual({
      success: true,
      projectPath: created,
    });
    expect(fs.existsSync(path.join(devHome, 'Ouijit', 'projects', 'My Widget', '.git'))).toBe(true);
    expect(fs.existsSync(path.join(world.home, 'Ouijit'))).toBe(false);
    expect(await projectPaths()).toContain(created);

    const legacy = path.join(devHome, 'Old Stuff', 'legacy app');
    fs.mkdirSync(legacy, { recursive: true });
    execSync('git init -q', { cwd: legacy });
    const opened = `ssh://devbox${legacy}`;
    expect(await local.call('add-project', opened)).toMatchObject({ success: true });
    expect(await projectPaths()).toContain(opened);

    expect(await cli(['project', 'create', 'From The CLI', '--machine', 'devbox'])).toEqual({
      success: true,
      projectPath: `${folder}/From The CLI`,
    });
    expect(fs.existsSync(path.join(devHome, 'Ouijit', 'projects', 'From The CLI', '.git'))).toBe(true);
    expect(await refusal(['project', 'create', 'Nowhere', '--machine', 'nowhere'])).toMatch(/No machine named nowhere/);
    const existing = path.join(devHome, 'existing');
    fs.mkdirSync(existing);
    execSync('git init -q', { cwd: existing });
    const onMachine = `ssh://devbox${existing}`;
    expect(await cli(['project', 'add', onMachine])).toMatchObject({ success: true });
    expect(await projectPaths()).toEqual(expect.arrayContaining([`${folder}/From The CLI`, onMachine]));

    const logo = path.join(root, 'logo.png');
    fs.writeFileSync(logo, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    expect(await refusal(['--project', onMachine, 'project', 'icon', 'set', logo])).toMatch(/project on a machine/);
    expect(await local.call('project:set-icon', onMachine, new Uint8Array(8))).toMatchObject({ problem: 'machine' });

    const source = path.join(root, 'widget-source');
    fs.mkdirSync(source);
    fs.writeFileSync(path.join(source, 'README.md'), '# widget\n');
    execSync('git init -q && git add -A && git -c user.email=t@t -c user.name=t commit -q -m init', { cwd: source });
    execFileSync('git', ['clone', '-q', '--bare', source, path.join(githubRepos, 'acme', 'widget.git')]);

    const pushed: unknown[][] = [];
    local.onPush((channel, args) => {
      if (channel === 'clone:changed') pushed.push(args);
    });
    const jobs = () => local.call<CloneJob[]>('clone:list');
    const widget = { host: 'github.com', owner: 'acme', repo: 'widget' };
    const clientWork = `ssh://devbox${devHome}/Client Work`;
    const projectPath = `${clientWork}/widget`;
    expect(await local.call('clone:start', { repo: widget, parentDir: clientWork })).toEqual({
      success: true,
      projectPath,
    });
    const refused = await until(jobs, (list) => list.some((job) => job.status === 'failed'), 'the clone never failed');
    expect(refused).toEqual([expect.objectContaining({ projectPath, status: 'failed', noAccess: true })]);
    expect(pushed.at(-1)).toEqual([refused, `ssh://devbox${devHome}`]);
    expect(fs.readdirSync(path.join(devHome, 'Client Work'))).toEqual([]);

    await local.call('machines:set-option', 'devbox', 'forwardAgent', true);
    await until(
      async () => sshLogged(),
      (log) => log.includes(' -A -T devbox'),
      'never dialed with the agent',
    );
    await until(devbox, (m) => m?.status === 'connected', 'never came back with the agent');
    await until(
      async () => {
        const now = await jobs();
        if (now.some((job) => job.status === 'failed')) {
          expect(await local.call('clone:retry', projectPath)).toEqual({ success: true, projectPath });
          await new Promise((resolve) => setTimeout(resolve, 1000));
        }
        return now;
      },
      (list) => list.length === 0,
      'the clone never landed',
    );
    expect(await projectPaths()).toContain(projectPath);
    const landed = path.join(devHome, 'Client Work', 'widget');
    expect(fs.readFileSync(path.join(landed, 'README.md'), 'utf8')).toBe('# widget\n');
    expect(execFileSync('git', ['remote', 'get-url', 'origin'], { cwd: landed, encoding: 'utf8' }).trim()).toBe(
      'git@github.com:acme/widget.git',
    );

    for (const [project, there] of [
      [created, path.join(devHome, 'Ouijit', 'projects', 'My Widget')],
      [opened, legacy],
      [projectPath, landed],
    ]) {
      const spawned = await spawnTerminal(local, project);
      expect(spawned).toMatchObject({ success: true });
      const printed = output(local, spawned.ptyId);
      local.send('pty:write', spawned.ptyId, 'echo "in [$PWD]"\r');
      await printed.waitFor(`in [${there}]`);
      local.send('pty:kill', spawned.ptyId);
    }
  }, 120_000);

  test('a call goes to another machine only for what is there: a list is split, and text, Chat and a path here stay here', async () => {
    const { there, chat } = await chatWithStandin();
    const here = path.join(root, 'here');
    fs.mkdirSync(here);
    git(here);
    expect(await local.call('add-project', here)).toMatchObject({ success: true });

    const localPaths = async () => (await projectPaths()).filter((p) => !p.startsWith('ssh://'));
    const before = await localPaths();
    const reordered = [here, ...before.filter((p) => p !== here)];
    expect(await local.call('reorder-projects', [there, ...reordered])).toEqual({ success: true });
    expect(await localPaths()).toEqual(reordered);

    const created = await local.call<{ task?: { taskNumber: number } }>(
      'task:create',
      here,
      'Look there',
      `${there} needs a look`,
    );
    expect(created.task?.taskNumber).toBeTruthy();
    expect(await local.call('task:get-all', here)).toContainEqual(expect.objectContaining({ name: 'Look there' }));
    const spawned = await spawnTerminal(local, here);
    const typed = output(local, spawned.ptyId);
    local.send('pty:write', spawned.ptyId, `${there}/typed-here\r`);
    await typed.waitFor('typed-here');
    local.send('pty:kill', spawned.ptyId);

    await local.call(
      'settings:set-global',
      `worktree:${there}`,
      JSON.stringify({ mode: 'clean-checkout', base: null }),
    );
    expect(await chat('settings', 'worktree', 'get', '--project', there)).toMatchObject({ mode: 'clean-checkout' });

    const followed = await chat<{ task: { taskNumber: number } }>(
      'task',
      'create',
      'Watched there',
      '--project',
      there,
    );
    await chat('chat', 'follow', String(followed.task.taskNumber), '--project', there);
    expect(await chat('chat', 'following')).toContainEqual(
      expect.objectContaining({ project: there, name: 'Watched there' }),
    );
    await local.call('chat:unfollow', `${there}#${followed.task.taskNumber}`);
    expect(await chat('chat', 'following')).not.toContainEqual(expect.objectContaining({ name: 'Watched there' }));

    const watcher = await chat<{ id: string }>(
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
    );
    const thereGet = () =>
      chat<{ state: string; needsYou: boolean }>('automation', 'get', watcher.id, '--machine', 'standin');
    await chat('automation', 'run', watcher.id, '--machine', 'standin');
    await until(thereGet, (a) => a.state === 'degraded', 'the run there never failed');
    expect(await thereGet()).toMatchObject({ needsYou: true });
    const listedHere = (await local.call<Array<{ id: string; folder: string }>>('automations:list')).find(
      (a) => a.id === watcher.id,
    )!;
    expect(listedHere.folder.startsWith('ssh://standin/')).toBe(true);
    await local.call('automations:seen', listedHere.folder);
    expect(await thereGet()).toMatchObject({ state: 'degraded', needsYou: false });
    for (let i = 0; i < 2; i++) {
      const logs = () => chat<Array<{ outcome: string }>>('automation', 'logs', watcher.id, '--machine', 'standin');
      const before = await logs();
      await chat('automation', 'run', watcher.id, '--machine', 'standin');
      await until(
        logs,
        (runs) => runs.length > before.length && runs[0].outcome !== 'running',
        'the run there never ended',
      );
    }
    expect(await thereGet()).toMatchObject({ state: 'failed', needsYou: true });
    expect(await chat('automation', 'dismiss', watcher.id, '--machine', 'standin')).toMatchObject({ needsYou: false });
    expect(await thereGet()).toMatchObject({ state: 'failed', needsYou: false });
    await chat('automation', 'delete', watcher.id, '--machine', 'standin');
  }, 120_000);

  // Last: it replaces the server every test above talks to.
  test('a server that starts dials the machines turned on, and lists their projects by name from its first answer', async () => {
    const { there } = await chatWithStandin();
    const named = (await local.call<Array<{ path: string; name: string }>>('get-projects')).find(
      (project) => project.path === there,
    );
    expect(named?.name).toBeTruthy();
    await local.shutDown();
    local = await startOuid(world, { env: localEnv() });
    expect(await local.call('get-projects')).toContainEqual(
      expect.objectContaining({ path: there, name: named!.name }),
    );
    await until(machine('standin'), (m) => m?.status === 'connected', 'standin was never dialed');
  }, 60_000);
});
