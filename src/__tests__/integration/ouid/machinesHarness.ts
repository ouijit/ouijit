import { execFileSync, execSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as net from 'node:net';
import type { AddressInfo } from 'node:net';
import * as path from 'node:path';
import { afterAll, beforeAll, expect } from 'vitest';
import { endTerminalsOf, pids, shutDown, signalAll, startOuid, tmpDir, type OuidProcess } from './ouidProcess';
import type { MachineInfo } from '../../../types';
import type { ChatSnapshot } from '../../../chat/model';
import { writeFakeExecutable } from '../../fakeExecutable';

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
export const root = tmpDir('ouijit-machines-');
export const remoteHome = path.join(root, 'remote-home');
export const bareHome = path.join(root, 'bare-home');
export const lockedHome = path.join(root, 'locked-home');
export const devHome = path.join(root, 'dev-home');
export const oldlibcHome = path.join(root, 'oldlibc-home');
const fakeSsh = path.join(root, 'ssh');
export const sshDown = path.join(root, 'down');
export const sshLog = path.join(root, 'ssh.log');
export const agentSocket = path.join(root, 'agent.sock');
for (const home of [remoteHome, bareHome, lockedHome, devHome, oldlibcHome]) fs.mkdirSync(home);
fs.mkdirSync(path.join(oldlibcHome, 'bin'));
writeFakeExecutable(
  path.join(oldlibcHome, 'bin', 'getconf'),
  '#!/bin/sh\n[ "$1" = GNU_LIBC_VERSION ] && echo "glibc 2.31"\n',
);
// GitHub, stood in for over SSH by a script that serves the repos under
// `github/` to a connection with an agent, and refuses one without, as GitHub
// does with no key it knows. Over HTTPS, as for anyone signed out, the private
// repos are not there.
export const githubRepos = path.join(root, 'github');
const githubBin = path.join(root, 'github-bin');
fs.mkdirSync(githubBin);
fs.mkdirSync(path.join(root, 'github-anonymous'));
writeFakeExecutable(
  path.join(githubBin, 'ssh'),
  `#!/bin/sh
for last; do :; done
[ -S "$SSH_AUTH_SOCK" ] || { echo "git@github.com: Permission denied (publickey)." >&2; exit 255; }
eval "set -- $last"
exec git upload-pack "\${0%/*}/../github/$2"
`,
);
// A Claude Code there that is signed in once \`.signed-in\` is in its home.
const devBin = path.join(devHome, 'bin');
fs.mkdirSync(devBin, { recursive: true });
writeFakeExecutable(
  path.join(devBin, 'claude'),
  `#!/bin/sh
case "$1" in
  --version) echo "2.1.400 (Claude Code)" ;;
  auth) if [ -e "$HOME/.signed-in" ]; then echo '{"loggedIn":true}'; else echo '{"loggedIn":false}'; exit 1; fi ;;
esac
`,
);
// Ahead of the system's ssh in the login PATH that ouid there takes up.
fs.writeFileSync(path.join(devHome, '.profile'), `PATH="${githubBin}:${devBin}:$PATH"; export PATH\n`);
fs.writeFileSync(
  path.join(devHome, '.gitconfig'),
  `[url "${path.join(root, 'github-anonymous')}/"]\n\tinsteadOf = https://github.com/\n`,
);
// Each machine's systemd user manager: none to run a unit, and one that notes what it is asked to enable.
const managerBin = path.join(root, 'manager-bin');
export const managerLog = path.join(root, 'systemctl.log');
fs.mkdirSync(managerBin);
writeFakeExecutable(path.join(managerBin, 'systemd-run'), '#!/bin/sh\nexit 1\n');
writeFakeExecutable(
  path.join(managerBin, 'systemctl'),
  `#!/bin/sh\necho "$*" >> "\${0%/*}/../systemctl.log"\n[ "$2" = start ] && exit 1\nexit 0\n`,
);
// A Linux that will not let its user linger.
fs.mkdirSync(path.join(bareHome, 'bin'));
writeFakeExecutable(
  path.join(bareHome, 'bin', 'loginctl'),
  '#!/bin/sh\ncase "$1" in show-user) echo no ;; *) exit 1 ;; esac\n',
);
writeFakeExecutable(
  fakeSsh,
  `#!/bin/sh
root="\${0%/*}"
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
PATH="$root/manager-bin:$PATH"
case "$host" in
  bare) home="$FAKE_BARE_HOME"; PATH="$FAKE_BARE_HOME/bin:$root/manager-bin:/usr/bin:/bin" ;;
  devbox) home="$FAKE_DEV_HOME"; export SHELL=/bin/sh; unset GH_TOKEN GITHUB_TOKEN; printf '\\033]0;devbox\\007' ;;
  oldlibc) home="$root/oldlibc-home"; PATH="$root/oldlibc-home/bin:$PATH" ;;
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
unset LINEAR_API_KEY SSH_AUTH_SOCK OUIJIT_E2E_CHAT XDG_CONFIG_HOME XDG_DATA_HOME XDG_STATE_HOME XDG_CACHE_HOME
[ "$host" = standin ] && [ -n "$FAKE_REMOTE_CHAT" ] && export OUIJIT_E2E_CHAT="$FAKE_REMOTE_CHAT"
[ -n "$forward" ] && export SSH_AUTH_SOCK="$FAKE_AGENT"
cd "$home" && HOME="$home" exec /bin/sh -c "$1"
`,
);
fs.mkdirSync(path.join(root, '.ssh'));
fs.writeFileSync(
  path.join(root, '.ssh', 'config'),
  'Host standin\n  HostName localhost\nHost bare\n  User builder\nHost *\n  Port 2200\n  ServerAliveInterval 30\n',
);
export const agent = net.createServer((socket) => socket.end());
const cassettes = path.resolve(__dirname, '../chat/cassettes');

// Linear, stood in for by a server that says who a key belongs to.
export const keysSeen: string[] = [];
export const linear = http.createServer((req, res) => {
  keysSeen.push(String(req.headers.authorization));
  res.setHeader('content-type', 'application/json');
  res.end(
    JSON.stringify({
      data: { viewer: { id: 'u1', name: 'Ada', displayName: 'ada' }, organization: { id: 'o1', name: 'Acme' } },
    }),
  );
});

export let local: OuidProcess;
let apiUrl = '';

async function startLocal(): Promise<void> {
  local = await startOuid(path.join(root, 'local'), localEnv());
  apiUrl = ((await local.connection.invoke('e2e:api', [])) as { url: string }).url;
}

beforeAll(async () => {
  await new Promise<void>((resolve) => linear.listen(0, '127.0.0.1', resolve));
  await new Promise<void>((resolve) => agent.listen(agentSocket, resolve));
  await startLocal();
}, 60_000);

export async function restartLocal(): Promise<void> {
  await shutDown(local);
  await startLocal();
}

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
    // An install compresses 160MB, which only a real network makes worth it.
    TAR_WRITER_OPTIONS: 'gzip:compression-level=0',
    GZIP: '-1',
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
  const homes = [remoteHome, bareHome, lockedHome, devHome];
  await Promise.all(homes.map(stopRemote));
  for (const home of homes) endTerminalsOf(path.join(home, '.ouijit', 'data'));
}, 60_000);

export async function until<T>(read: () => Promise<T>, ok: (value: T) => boolean, what: string): Promise<T> {
  const deadline = Date.now() + 45_000;
  for (;;) {
    const value = await read();
    if (ok(value)) return value;
    if (Date.now() > deadline) throw new Error(`${what}: ${JSON.stringify(value)}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

export function ouijit(credentialFile: string, ...args: string[]): string {
  return execFileSync(process.execPath, [path.resolve(__dirname, '../../../../dist-cli/ouijit.js'), ...args], {
    env: { ...process.env, OUIJIT_API_URL: apiUrl, OUIJIT_CREDENTIAL_FILE: credentialFile },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

let standinChat: Promise<ChatWithStandin> | null = null;

interface ChatWithStandin {
  there: string;
  chatId: string;
  cli: (credentialFile: string, ...args: string[]) => unknown;
  /** As Chat, on the host. */
  chat: (...args: string[]) => Promise<unknown>;
  told: (needle: string) => Promise<unknown>;
  /** Stopped, so the next thing it is told starts it again: a replayed turn never finishes. */
  freshChat: () => Promise<void>;
}

/** standin connected with a project on it, and Chat running here on the host. */
export function chatWithStandin(): Promise<ChatWithStandin> {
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
    const cli = (credentialFile: string, ...args: string[]) => JSON.parse(ouijit(credentialFile, ...args)) as unknown;
    return {
      there,
      chatId,
      cli,
      // Issued for each call: Chat's own access goes when it stops, and comes back new when it starts.
      chat: async (...args: string[]) =>
        cli((await connection.invoke('e2e:credential-for', [chatId, true])) as string, ...args),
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

export function machine(host: string): () => Promise<MachineInfo> {
  return async () =>
    ((await local.connection.invoke('machines:list', [])) as MachineInfo[]).find((m) => m.host === host)!;
}

/** End the ouid running in a stand-in home, as a reboot there would. */
export async function stopRemote(home: string): Promise<void> {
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
export async function offline(host: string, home: string, change: () => void): Promise<void> {
  await local.connection.invoke('machines:set-enabled', [host, false]);
  await stopRemote(home);
  change();
  await local.connection.invoke('machines:set-enabled', [host, true]);
}
