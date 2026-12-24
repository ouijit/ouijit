import { execFileSync, execSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as http from 'node:http';
import * as net from 'node:net';
import type { AddressInfo } from 'node:net';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { output, pids, shutDown, signalAll, startOuid, tmpDir, type OuidProcess } from './ouidProcess';
import type { CloneJob, MachineInfo } from '../../../types';
import type { ChatSnapshot } from '../../../chat/model';
import type { HomeChatState } from '../../../chat/preferences';
import { applyPatch } from '../../../orchestration/patch';
import type { OrchestrationMessage, OrchestrationPatch, OrchestrationSnapshot } from '../../../orchestration/types';

// ssh, stood in for by a script that runs the command here, as another user
// would: under a home of its own, so the remote ouid installs and keeps its
// state there. `bare` is a machine with no Node, whose user cannot linger.
// `locked` refuses a key until a login has made the shared connection; it is
// reached as a typed target, `me@locked:2222`. A forwarded agent arrives as
// SSH_AUTH_SOCK, as with ssh -A. `devbox` has no gh signed in and reaches
// GitHub through the stand-in below. A host listed in `down` refuses every
// connection. `rekeyed` answers with a host key other than the one known for
// it, and `oldlibc` has glibc 2.31. devbox's login shell sets the terminal's
// title as it starts, as config.fish may, leaving a line unended before any
// command's output.
const root = tmpDir('ouijit-machines-');
const remoteHome = path.join(root, 'remote-home');
const bareHome = path.join(root, 'bare-home');
const lockedHome = path.join(root, 'locked-home');
const devHome = path.join(root, 'dev-home');
const oldlibcHome = path.join(root, 'oldlibc-home');
const fakeSsh = path.join(root, 'ssh');
const sshDown = path.join(root, 'down');
const sshLog = path.join(root, 'ssh.log');
const agentSocket = path.join(root, 'agent.sock');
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
// A Claude Code there that is signed in once \`.signed-in\` is in its home.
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
// Ahead of the system's ssh in the login PATH that ouid there takes up.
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
// A Linux that will not let its user linger.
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
  bare) home="$FAKE_BARE_HOME"; PATH="$FAKE_BARE_HOME/bin:${managerBin}:/usr/bin:/bin" ;;
  devbox) home="$FAKE_DEV_HOME"; export SHELL=/bin/sh; unset GH_TOKEN GITHUB_TOKEN XDG_CONFIG_HOME; printf '\\033]0;devbox\\007' ;;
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
fs.mkdirSync(path.join(root, '.ssh'));
fs.writeFileSync(
  path.join(root, '.ssh', 'config'),
  'Host standin\n  HostName localhost\nHost bare\n  User builder\nHost *\n  Port 2200\n  ServerAliveInterval 30\n',
);
const agent = net.createServer((socket) => socket.end());
const cassettes = path.resolve(__dirname, '../chat/cassettes');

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

let local: OuidProcess;

beforeAll(async () => {
  await new Promise<void>((resolve) => linear.listen(0, '127.0.0.1', resolve));
  await new Promise<void>((resolve) => agent.listen(agentSocket, resolve));
  local = await startOuid(path.join(root, 'local'), localEnv());
}, 60_000);

function localEnv(): Record<string, string> {
  return {
    HOME: root,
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
    FAKE_REMOTE_CHAT: path.join(cassettes, 'claude'),
  };
}

afterAll(async () => {
  for (const host of ['standin', 'bare', 'me@locked:2222', 'devbox']) {
    await local?.connection.invoke('machines:set-enabled', [host, false]).catch(() => undefined);
  }
  if (local) await shutDown(local);
  linear.close();
  agent.close();
  // The remote ouids outlive the bridge, as they would on a real machine, and write their state as they stop.
  await Promise.all([remoteHome, bareHome, lockedHome, devHome].map(stopRemote));
});

async function until<T>(read: () => Promise<T>, ok: (value: T) => boolean, what: string): Promise<T> {
  const deadline = Date.now() + 45_000;
  for (;;) {
    const value = await read();
    if (ok(value)) return value;
    if (Date.now() > deadline) throw new Error(`${what}: ${JSON.stringify(value)}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

function ouijit(token: string, ...args: string[]): string {
  return execFileSync(process.execPath, [path.resolve(__dirname, '../../../../dist-cli/ouijit.js'), ...args], {
    env: { ...process.env, OUIJIT_API_URL: chatApiUrl, OUIJIT_API_TOKEN: token },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

let chatApiUrl = '';
let standinChat: Promise<ChatWithStandin> | null = null;

interface ChatWithStandin {
  there: string;
  chatId: string;
  cli: (token: string, ...args: string[]) => unknown;
  /** As Chat, on the host. */
  chat: (...args: string[]) => Promise<unknown>;
  told: (needle: string) => Promise<unknown>;
  /** Stopped, so the next thing it is told starts it again: a replayed turn never finishes. */
  freshChat: () => Promise<void>;
}

/** standin connected with a project on it, and Chat running here on the host. */
function chatWithStandin(): Promise<ChatWithStandin> {
  standinChat ??= (async () => {
    const { connection } = local;
    await connection.invoke('machines:set-enabled', ['standin', true]);
    await connection.invoke('machines:connect', ['standin']);
    if ((await machine('standin')()).status === 'needs_install')
      await connection.invoke('machines:install', ['standin']);
    await until(machine('standin'), (m) => m.status === 'connected', 'never connected');
    const repo = path.join(remoteHome, 'followed');
    fs.mkdirSync(repo);
    execSync('git init -q && git -c user.email=t@t -c user.name=t commit -q --allow-empty -m init', { cwd: repo });
    const there = `ssh://standin${repo}`;
    expect(await connection.invoke('add-project', [there])).toMatchObject({ success: true });

    await connection.invoke('settings:set-global', ['chat:enabled', '1']);
    await connection.invoke('settings:set-global', ['homeChat:sandbox', 'none']);
    const chatId = ((await connection.invoke('homeChat:start', [])) as ChatSnapshot).info.id;
    const transcript = () => connection.invoke('chat:snapshot', [chatId]) as Promise<ChatSnapshot>;
    await until(transcript, (snapshot) => snapshot.info.status === 'idle', 'Chat never started');
    chatApiUrl = ((await connection.invoke('e2e:api', [])) as { url: string }).url;
    const cli = (token: string, ...args: string[]) => JSON.parse(ouijit(token, ...args)) as unknown;
    return {
      there,
      chatId,
      cli,
      // Issued for each call: Chat's own token goes when it stops, and comes back new when it starts.
      chat: async (...args: string[]) =>
        cli((await connection.invoke('e2e:token-for', [chatId, true])) as string, ...args),
      told: (needle: string) =>
        until(
          transcript,
          (snapshot) =>
            snapshot.nodes.some((node) => node.kind === 'user_message' && node.wake && node.text.includes(needle)),
          `Chat was never told ${needle}`,
        ),
      freshChat: () => connection.invoke('chat:stop', [chatId]) as Promise<void>,
    };
  })();
  return standinChat;
}

function machine(host: string): () => Promise<MachineInfo> {
  return async () =>
    ((await local.connection.invoke('machines:list', [])) as MachineInfo[]).find((m) => m.host === host)!;
}

/** End the ouid running in a stand-in home, as a reboot there would. */
async function stopRemote(home: string): Promise<void> {
  const pattern = `${home}/.ouijit/ouid/ouid.cjs`;
  const running = pids(pattern).split('\n').filter(Boolean);
  signalAll(pattern, 'TERM');
  // The machine's connection may start the next one before this looks, so it waits for these to go.
  await until(
    async () => pids(pattern).split('\n'),
    (now) => !running.some((pid) => now.includes(pid)),
    'the remote ouid never stopped',
  );
}

/** Let go of a machine, change what is on it while nothing is connected, and turn it back on. */
async function offline(host: string, home: string, change: () => void): Promise<void> {
  await local.connection.invoke('machines:set-enabled', [host, false]);
  await stopRemote(home);
  change();
  await local.connection.invoke('machines:set-enabled', [host, true]);
}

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
    const api = (await connection.invoke('e2e:api', [])) as { url: string; token: string };
    const cli = (...args: string[]) =>
      JSON.parse(
        execFileSync(process.execPath, [path.resolve(__dirname, '../../../../dist-cli/ouijit.js'), ...args], {
          env: { ...process.env, OUIJIT_API_URL: api.url, OUIJIT_API_TOKEN: api.token },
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

  test('a machine without Node is given the one this ouid runs on; it says how to keep agents past logout, starts at login when asked, and refuses sandboxes without a verified nono', async () => {
    const { connection } = local;
    // Already fetched, as one machine like it would have had it fetched.
    const cached = path.join(
      local.userData,
      'ouid',
      'runtimes',
      `node-v${process.versions.node}-${process.platform}-${process.arch}`,
      'bin',
      'node',
    );
    fs.mkdirSync(path.dirname(cached), { recursive: true });
    fs.copyFileSync(process.execPath, cached);

    const bare = machine('bare');
    await connection.invoke('machines:set-enabled', ['bare', true]);
    await connection.invoke('machines:install', ['bare']);
    expect(await bare()).toMatchObject({
      status: 'connected',
      linger: `sudo loginctl enable-linger ${os.userInfo().username}`,
    });
    const shipped = path.join(bareHome, '.ouijit', 'ouid', 'node', 'bin', 'node');
    expect(fs.existsSync(shipped)).toBe(true);

    const repo = path.join(bareHome, 'proj');
    fs.mkdirSync(repo);
    execSync('git init -q', { cwd: repo });
    const there = `ssh://bare${repo}`;
    expect(await connection.invoke('add-project', [there])).toMatchObject({ success: true });
    const spawned = (await connection.invoke('pty:spawn', [
      { cwd: there, projectPath: there, cols: 80, rows: 24 },
    ])) as {
      ptyId: string;
    };
    const printed = output(connection, spawned.ptyId);
    connection.send('pty:write', [spawned.ptyId, 'ouijit --help >/dev/null && echo "cli=$(command -v ouijit)"\r']);
    await printed.waitFor(`cli=${path.join(bareHome, '.config', 'Ouijit', 'bin', 'ouijit')}`);
    connection.send('pty:kill', [spawned.ptyId]);

    // A Mac there starts it at login with a launch agent of its own; a Linux, with a systemd user unit.
    await connection.invoke('machines:set-option', ['bare', 'startAtBoot', true]);
    if (process.platform === 'darwin') {
      const plist = path.join(bareHome, 'Library', 'LaunchAgents', 'com.ouijit.ouid.remote.plist');
      expect(fs.readFileSync(plist, 'utf8')).toMatch(/<key>RunAtLoad<\/key>\s*<true\/>/);
      expect(fs.readFileSync(plist, 'utf8')).toContain(path.join(bareHome, '.ouijit', 'ouid', 'ouid'));
      await connection.invoke('machines:set-option', ['bare', 'startAtBoot', false]);
      expect(fs.existsSync(plist)).toBe(false);
    } else {
      const unit = path.join(bareHome, '.config', 'systemd', 'user', 'ouijit-ouid.service');
      expect(fs.readFileSync(unit, 'utf8')).toContain('ExecStart=%h/.ouijit/ouid/ouid');
      expect(fs.readFileSync(managerLog, 'utf8')).toContain('--user enable ouijit-ouid.service');
      await connection.invoke('machines:set-option', ['bare', 'startAtBoot', false]);
      expect(fs.existsSync(unit)).toBe(false);
      expect(fs.readFileSync(managerLog, 'utf8')).toContain('--user disable ouijit-ouid.service');
    }

    const reason = 'No sandbox here: nono could not be verified (no release for it)';
    await offline('bare', bareHome, () =>
      fs.writeFileSync(path.join(bareHome, '.ouijit', 'ouid', 'no-sandbox'), reason),
    );
    await connection.invoke('machines:connect', ['bare']);
    expect(await bare()).toMatchObject({ status: 'connected', noSandbox: reason });
    const refused = (await connection
      .invoke('pty:spawn', [{ cwd: there, projectPath: there, cols: 80, rows: 24, sandbox: 'nono' }])
      .catch((error: Error) => ({ success: false, error: error.message }))) as { success: boolean; error?: string };
    expect(refused).toMatchObject({ success: false, error: expect.stringContaining(reason) });

    // Trying again puts a verified nono beside the same release, which takes it up without restarting.
    await connection.invoke('machines:retry-sandbox', ['bare']);
    const verified = await bare();
    expect(verified.status).toBe('connected');
    expect(verified.noSandbox).toBeUndefined();
    expect(fs.existsSync(path.join(bareHome, '.ouijit', 'ouid', 'no-sandbox'))).toBe(false);
    const sandboxed = (await connection
      .invoke('pty:spawn', [{ cwd: there, projectPath: there, cols: 80, rows: 24, sandbox: 'nono' }])
      .catch((error: Error) => ({ success: false, error: error.message }))) as { success: boolean; ptyId?: string };
    expect(sandboxed).toMatchObject({ success: true });
    connection.send('pty:kill', [sandboxed.ptyId!]);
  }, 120_000);

  test('a machine is saved only once its ouid answers: a login it needs or a system it cannot run on is said so, cancelling keeps nothing, and removing it deletes what was installed', async () => {
    const { connection } = local;
    await expect(connection.invoke('machines:add', ['-oProxyCommand=touch x'])).rejects.toThrow(/Enter a host/);
    const host = 'me@locked:2222';
    const locked = machine(host);
    const listed = async () => ((await connection.invoke('machines:list', [])) as MachineInfo[]).map((m) => m.host);

    await connection.invoke('machines:add', [host, 'lab']);
    expect(await until(locked, (m) => !!m?.adding?.error, 'never failed')).toMatchObject({
      name: 'lab',
      target: host,
      added: false,
      adding: { error: { reason: "Needs login: ssh couldn't log in with your keys.", login: true } },
    });
    expect(fs.readFileSync(sshLog, 'utf8')).toContain('-p 2222 me@locked');
    await connection.invoke('machines:cancel-add', [host]);
    expect(await listed()).not.toContain(host);

    await connection.invoke('machines:add', [host, 'lab']);
    await until(locked, (m) => !!m?.adding?.error, 'never failed again');
    const { command, cwd } = (await connection.invoke('machines:login-command', [host])) as {
      command: string;
      cwd: string;
    };
    expect(command).toContain('ControlMaster=auto');
    execSync(command, { cwd, env: { ...process.env, FAKE_SSH_LOG: sshLog } });
    // Used at once, well inside the two minutes a failed login waits; installing waits for the user's say-so.
    const consent = await until(locked, (m) => !!m?.adding?.consent, 'the login was not used at once');
    expect(consent.adding!.consent!.map((row) => row.where)).toContain('~/.ouijit/ouid/ouid');
    expect(fs.existsSync(path.join(lockedHome, '.ouijit'))).toBe(false);
    expect(consent.added).toBe(false);

    await connection.invoke('machines:install', [host]);
    const added = await until(locked, (m) => m?.status === 'connected', 'never connected');
    expect(added).toMatchObject({ name: 'lab', added: true });
    expect(added.adding).toBeUndefined();

    // Turned off, it is connected to again to be uninstalled.
    await connection.invoke('machines:set-enabled', [host, false]);
    expect(await connection.invoke('machines:remove', [host])).toMatchObject({ removed: true, uninstalled: true });
    expect(await listed()).not.toContain(host);
    expect(fs.existsSync(path.join(lockedHome, '.ouijit'))).toBe(false);

    // A host key that has changed, and a glibc older than what would be copied runs on, are refused before anything is.
    await connection.invoke('machines:add', ['rekeyed']);
    expect((await until(machine('rekeyed'), (m) => !!m?.adding?.error, 'rekeyed never failed')).adding).toMatchObject({
      error: { reason: 'Needs login: its host key has changed.', login: true },
    });
    await connection.invoke('machines:cancel-add', ['rekeyed']);
    await connection.invoke('machines:add', ['oldlibc']);
    expect((await until(machine('oldlibc'), (m) => !!m?.adding?.error, 'oldlibc never failed')).adding).toMatchObject({
      error: { reason: 'It has glibc 2.31; Ouijit needs 2.34 or newer', login: false },
    });
    await connection.invoke('machines:cancel-add', ['oldlibc']);
    expect(fs.readdirSync(oldlibcHome)).toEqual(['bin']);
    expect(await listed()).not.toContain('oldlibc');
  }, 90_000);
  test('the CLI does what Settings → Machines does, installing only when told to, and only from a host terminal', async () => {
    const api = (await local.connection.invoke('e2e:api', [])) as { url: string; token: string };
    const ouijit = (...args: (string | Record<string, string>)[]) =>
      execFileSync(
        process.execPath,
        [
          path.resolve(__dirname, '../../../../dist-cli/ouijit.js'),
          'machine',
          ...args.filter((arg) => typeof arg === 'string'),
        ],
        {
          env: {
            ...process.env,
            OUIJIT_API_URL: api.url,
            OUIJIT_API_TOKEN: api.token,
            ...args.find((a) => typeof a !== 'string'),
          },
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      );
    const cli = (...args: string[]) => JSON.parse(ouijit(...args)) as MachineInfo & MachineInfo[];
    const host = 'cli@locked:2222';
    const listed = () => cli('list').find((m) => m.host === host);

    expect(cli('hosts')).toContainEqual({ host: 'bare', target: 'builder@bare:2200' });

    expect(cli('add', host, '--name', 'desk')).toMatchObject({
      name: 'desk',
      added: false,
      adding: { error: { login: true } },
    });
    cli('cancel', 'desk');
    expect(listed()).toBeUndefined();

    cli('add', host, '--name', 'desk');
    const { command, cwd } = cli('login', 'desk') as unknown as { command: string; cwd: string };
    execSync(command, { cwd, env: { ...process.env, FAKE_SSH_LOG: sshLog } });
    const waiting = await until(
      async () => listed(),
      (m) => !!m?.adding?.consent,
      'never asked to install',
    );
    expect(waiting.adding!.consent!.map((row) => row.where)).toContain('~/.ouijit/ouid/ouid');
    expect(fs.existsSync(path.join(lockedHome, '.ouijit'))).toBe(false);

    cli('install', 'desk');
    const added = await until(
      async () => listed(),
      (m) => m?.status === 'connected',
      'never connected',
    );
    expect(added).toMatchObject({ name: 'desk', added: true, startAtBoot: false, forwardAgent: false });
    const probed = await until(
      async () => listed(),
      (m) => !!m?.agents,
      'its agents were never checked',
    );
    expect(probed.agents).toEqual(expect.arrayContaining([expect.objectContaining({ agent: 'claude' })]));

    expect(cli('set', 'desk', '--start-at-boot', 'on', '--forward-agent', 'on')).toMatchObject({
      startAtBoot: true,
      forwardAgent: true,
    });
    expect(() => ouijit('set', 'desk', '--start-at-boot', 'maybe')).toThrow(/Must be on or off/);
    await until(
      async () => cli('reconnect', 'desk'),
      (m) => m.status === 'connected',
      'never reconnected',
    );
    await until(
      async () => cli('trust', 'desk'),
      (m) => m.status === 'connected',
      'not trusted again',
    );
    expect(cli('set', 'desk', '--enabled', 'off')).toMatchObject({ enabled: false });
    expect(cli('set', 'desk', '--enabled', 'on')).toMatchObject({ enabled: true });
    expect(() => ouijit('reconnect', 'nowhere')).toThrow(/No machine named nowhere/);

    const sandboxed = (await local.connection.invoke('e2e:token-for', ['pty-none'])) as string;
    expect(() => ouijit('remove', 'desk', { OUIJIT_API_TOKEN: sandboxed })).toThrow(/Forbidden/);

    fs.writeFileSync(sshDown, 'cli@locked\n');
    cli('set', 'desk', '--enabled', 'off');
    expect(() => ouijit('remove', 'desk')).toThrow(
      /Couldn't reach desk, so nothing on it was uninstalled\. To forget it here anyway: ouijit machine remove desk --forget/,
    );
    expect(listed()).toMatchObject({ name: 'desk', added: true });

    expect(cli('remove', 'desk', '--forget')).toMatchObject({ success: true, removed: host, uninstalled: false });
    expect(listed()).toBeUndefined();
    expect(fs.existsSync(path.join(lockedHome, '.ouijit'))).toBe(true);
    fs.rmSync(sshDown);
  }, 120_000);

  test('Chat follows a task on the machine as it does one here, and hears what happens to it there', async () => {
    const { there, cli, chat, told, freshChat } = await chatWithStandin();
    const api = (await local.connection.invoke('e2e:api', [])) as { url: string; token: string };

    const started = (await chat('task', 'create-and-start', 'Followed there', '--project', there, '--skip-hook')) as {
      task: { taskNumber: number };
    };
    const number = String(started.task.taskNumber);
    const followed = { task: started.task.taskNumber, project: there, name: 'Followed there', status: 'in_progress' };
    expect(await chat('chat', 'following')).toEqual([followed]);

    await chat('chat', 'unfollow', number, '--project', there);
    expect(await chat('chat', 'following')).toEqual([]);
    await chat('chat', 'follow', number, '--project', there);
    expect(await chat('chat', 'following')).toEqual([followed]);

    // Moved there by someone else, Chat is told; a hook failing there, which that machine reports, too.
    cli(api.token, 'task', 'set-status', number, 'in_review', '--project', there);
    await told(`Followed there (T-${number} in followed) moved from In progress to In review.`);
    await freshChat();
    await local.connection.invoke('homeChat:wake', [
      'hookFailed',
      'The review hook on Followed there failed',
      'The review hook failed',
      { projectPath: there, taskNumber: started.task.taskNumber },
    ]);
    await told('The review hook on Followed there failed');
    await chat('chat', 'unfollow', number, '--project', there);
  }, 120_000);

  test('Chat follows a chat on the machine, and hears of its approvals, its turns and its being cut off by a restart there', async () => {
    const { connection } = local;
    const { there, chatId, chat, told, freshChat } = await chatWithStandin();
    const worker = (
      (await connection.invoke('chat:start', [
        { agent: 'claude', projectPath: there, cwd: there, taskId: null, mode: 'default', label: 'Worker there' },
      ])) as ChatSnapshot
    ).info.id;
    const status = async () =>
      ((await connection.invoke('chat:snapshot', [worker])) as ChatSnapshot | null)?.info.status;
    await until(status, (s) => s === 'idle', 'the chat there never started');

    await chat('chat', 'follow', worker);
    expect(await chat('chat', 'following')).toEqual([{ chat: worker, label: 'Worker there', status: 'idle' }]);
    const sidebar = async () => ((await connection.invoke('homeChat:list', [])) as HomeChatState).following[chatId];
    expect(await sidebar()).toEqual([{ chat: worker, projectPath: there, label: 'Worker there' }]);
    await chat('chat', 'unfollow', worker);
    expect(await chat('chat', 'following')).toEqual([]);

    // Messaged by Chat, it is followed again; it waits on approval, and a restart there cuts the turn off.
    await freshChat();
    await chat('chat', 'send', worker, 'Create a file named hello.txt containing the single word hi.');
    expect(await sidebar()).toEqual([{ chat: worker, projectPath: there, label: 'Worker there' }]);
    await told(`Worker there, chat ${worker}, is waiting on an approval`);
    await freshChat();
    await stopRemote(remoteHome);
    await until(machine('standin'), (m) => m.status === 'connected', 'never came back');
    await told(`Worker there, chat ${worker}, was cut off mid-turn when Ouijit restarted.`);

    // Taken up again, it asks once more, and once allowed it finishes its turn.
    await until(status, (s) => s === 'idle', 'the chat there never came back');
    await chat('chat', 'send', worker, 'Create a file named hello.txt containing the single word hi.');
    const pending = await until(
      async () => connection.invoke('chat:snapshot', [worker]) as Promise<ChatSnapshot>,
      (snapshot) => snapshot.nodes.some((node) => node.kind === 'request' && node.status === 'pending'),
      'never asked again',
    );
    const request = pending.nodes.find((node) => node.kind === 'request' && node.status === 'pending')!;
    await freshChat();
    await connection.invoke('chat:answer', [worker, request.id, { kind: 'option', optionId: 'allow' }]);
    await told(`Worker there, chat ${worker}, finished its turn.`);
  }, 180_000);

  test("the Overview shows the machine's own part live: its chats and tasks, Chat's follow across, a message each way, and Not reachable while it is gone", async () => {
    const { connection } = local;
    const { there, chatId, chat, freshChat } = await chatWithStandin();
    let seen: OrchestrationSnapshot = { parts: [] };
    const messages: OrchestrationMessage[] = [];
    connection.onPush((channel, args) => {
      if (channel === 'orchestration:patch') seen = applyPatch(seen, args[0] as OrchestrationPatch) ?? seen;
      if (channel === 'orchestration:message') messages.push(args[0] as OrchestrationMessage);
    });
    const part = (host: string) => seen.parts.find((p) => p.host === host);
    const look = async () => {
      seen = (await connection.invoke('orchestration:watch', ['overview-test'])) as OrchestrationSnapshot;
      return seen;
    };

    const started = (await chat('task', 'create-and-start', 'Seen there', '--project', there, '--skip-hook')) as {
      task: { taskNumber: number };
    };
    const key = `${there}#${started.task.taskNumber}`;
    const worker = (
      (await connection.invoke('chat:start', [
        { agent: 'claude', projectPath: there, cwd: there, taskId: null, mode: 'default', label: 'Overview worker' },
      ])) as ChatSnapshot
    ).info.id;
    await until(
      async () => ((await connection.invoke('chat:snapshot', [worker])) as ChatSnapshot | null)?.info.status,
      (s) => s === 'idle',
      'the chat there never started',
    );

    await until(look, () => !!part('standin')?.chats.some((c) => c.id === worker), 'the machine never joined');
    const held = setInterval(() => void connection.invoke('orchestration:renew', ['overview-test']), 5_000);
    expect(part('standin')).toMatchObject({ name: 'standin', state: 'live' });
    expect(part('standin')!.tasks.map((t) => [t.key, t.name, t.status])).toContainEqual([
      key,
      'Seen there',
      'in_progress',
    ]);
    // Chat's follow is kept here, and joins it to the task there.
    expect(part('local')!.follows).toContainEqual({ subject: key, chat: chatId });

    await freshChat();
    await chat('chat', 'send', worker, 'Say hi.');
    await until(
      async () => messages,
      (all) => all.some((m) => m.from === chatId && m.to === worker),
      'no message went there',
    );

    await stopRemote(remoteHome);
    await until(
      async () => part('standin')?.state,
      (state) => state === 'unreachable',
      'never went unreachable',
    );
    expect(part('standin')!.tasks.map((t) => t.key)).toContain(key);
    await until(machine('standin'), (m) => m.status === 'connected', 'never came back');
    await until(
      async () => part('standin')?.state,
      (state) => state === 'live',
      'never came back live',
    );
    clearInterval(held);
    await connection.invoke('orchestration:unwatch', ['overview-test']);
    await chat('chat', 'unfollow', String(started.task.taskNumber), '--project', there);
  }, 180_000);

  test("a sandboxed Chat works on the machine's projects at its CLI access, and asks for the rest", async () => {
    const { there, chatId } = await chatWithStandin();
    const { connection } = local;
    // A token's access is read from its chat while it runs.
    await connection.invoke('homeChat:start', []);
    const homeDir = ((await connection.invoke('chat:snapshot', [chatId])) as ChatSnapshot).info.projectPath;
    const atAccess = async (level: string) => {
      await connection.invoke('settings:set-global', [`sandboxCliAccess:${homeDir}`, level]);
      const token = (await connection.invoke('e2e:token-for', [chatId])) as string;
      return (...args: string[]) => ouijit(token, ...args);
    };

    const board = await atAccess('all');
    const started = JSON.parse(
      board('task', 'create-and-start', 'Started from a sandbox', '--project', there, '--skip-hook'),
    ) as { task: { taskNumber: number } };
    const number = String(started.task.taskNumber);
    board('task', 'set-status', number, 'in_review', '--project', there, '--skip-hook');
    expect(JSON.parse(board('project', 'create', 'Sandboxed', '--machine', 'standin'))).toMatchObject({
      success: true,
      projectPath: `ssh://standin${remoteHome}/Ouijit/projects/Sandboxed`,
    });
    expect(() => board('chat', 'open', '--project', there)).toThrow(
      /Forbidden: .*ouijit ask run .* -- ouijit chat open --project/,
    );

    const view = await atAccess('read');
    expect(JSON.parse(view('task', 'get', number, '--project', there))).toMatchObject({ status: 'in_review' });
    expect(() => view('project', 'create', 'Viewed', '--machine', 'standin')).toThrow(/Forbidden/);
    view('chat', 'follow', number, '--project', there);
    expect(JSON.parse(view('chat', 'following'))).toContainEqual(expect.objectContaining({ task: Number(number) }));
    expect(() => view('task', 'set-status', number, 'done', '--project', there)).toThrow(
      /Forbidden: .*ouijit ask run .* -- ouijit task set-status/,
    );
    expect(JSON.parse(view('task', 'get', number, '--project', there))).toMatchObject({ status: 'in_review' });
  }, 120_000);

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
    const api = (await connection.invoke('e2e:api', [])) as { url: string; token: string };
    chatApiUrl = api.url;
    const cli = (...args: string[]) => JSON.parse(ouijit(api.token, ...args)) as unknown;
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
    await shutDown(local);
    local = await startOuid(path.join(root, 'local'), localEnv());
    expect(await local.connection.invoke('get-projects', [])).toContainEqual(
      expect.objectContaining({ path: there, name: named!.name }),
    );
    await until(machine('standin'), (m) => m.status === 'connected', 'standin was never dialed');
  }, 60_000);
});
