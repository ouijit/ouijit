/**
 * Configurable userData and DB path abstraction.
 *
 * Defaults to platform-standard locations. Electron app overrides via
 * setUserDataPath() at startup. CLI uses the defaults or --dev flag.
 */

import * as path from 'node:path';
import * as os from 'node:os';
import * as fsSync from 'node:fs';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { withoutProtected } from './protectedPaths';
import { SANDBOX_COMMAND } from './sandbox/contract';
import { userEnvLoaded } from './userEnv';

const execFileAsync = promisify(execFile);

let _userDataPath: string | null = null;
let _worktreesRoot: string | null = null;
let _devResourcesRoot: string | null = null;
let _automationsRoot: string | null = null;
const _bundledBinaryCache = new Map<string, string>();

/**
 * Point resolution at a repo checkout's `resources/` dir. In dev/unpackaged
 * runs `process.resourcesPath` is Electron's own resources, so without this
 * the vendored binaries and packs (fetched by postinstall) are invisible and
 * dev silently diverges from packaged builds by falling back to PATH.
 */
export function setDevResourcesRoot(p: string): void {
  _devResourcesRoot = p;
  _bundledBinaryCache.clear();
}

/** Look for a bundled binary again, as one was installed after it was first looked for. */
export function forgetBundledBinary(name: string): void {
  _bundledBinaryCache.delete(name);
}

/** Candidate absolute paths for a bundled resource, packaged root first. */
function bundledCandidates(...segments: string[]): string[] {
  const roots = [process.resourcesPath, _devResourcesRoot].filter((r): r is string => !!r);
  return roots.map((root) => path.join(root, ...segments));
}

/**
 * Resolve a bundled CLI binary: the executable copy under the app's resources
 * (packaged) or the repo's `resources/` dir (dev) if it exists, otherwise the
 * bare name for PATH lookup (user-installed). Shared by the sandbox backends
 * so they bundle and resolve the same way. The bundled path is fixed for the
 * process lifetime, so the `accessSync` probe is memoized — the nono spawn
 * path resolves each binary several times per spawn.
 */
export function resolveBundledBinary(name: string): string {
  const cached = _bundledBinaryCache.get(name);
  if (cached != null) return cached;
  let resolved = name;
  for (const candidate of bundledCandidates('bin', name)) {
    try {
      fsSync.accessSync(candidate, fsSync.constants.X_OK);
      resolved = candidate;
      break;
    } catch {
      // keep looking
    }
  }
  _bundledBinaryCache.set(name, resolved);
  return resolved;
}

/**
 * Resolve a bundled resource directory shipped under the app's `resources`
 * (e.g. `share/nono/packages`), checking the packaged root then the dev repo
 * root. Returns the absolute path when it exists, else null so callers fall
 * back to fetching at runtime.
 */
export function resolveBundledResourceDir(...segments: string[]): string | null {
  for (const candidate of bundledCandidates(...segments)) {
    try {
      fsSync.accessSync(candidate);
      return candidate;
    } catch {
      // keep looking
    }
  }
  return null;
}

/** Whether a binary is present, bundled or on PATH. */
export async function isBundledBinaryInstalled(name: string): Promise<boolean> {
  if (resolveBundledBinary(name) !== name) return true;
  await userEnvLoaded();
  try {
    await execFileAsync('which', [name], { env: { ...process.env, PATH: withoutProtected(process.env.PATH ?? '') } });
    return true;
  } catch {
    return false;
  }
}

function defaultUserDataPath(): string {
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'ouijit');
  }
  // Linux / other: XDG_CONFIG_HOME or ~/.config
  const configDir = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(configDir, 'ouijit');
}

export function getWrapperBinDir(): string {
  return path.join(getOuijitDir(), 'bin');
}

/** The Ouijit dir holding the agent wrapper scripts (under bin/) and the CLI reference. */
export function getOuijitDir(): string {
  return path.join(os.homedir(), '.config', 'Ouijit');
}

export function setUserDataPath(p: string): void {
  _userDataPath = p;
}

export function setWorktreesRoot(p: string): void {
  _worktreesRoot = p;
}

export function getWorktreesRoot(): string {
  return _worktreesRoot ?? path.join(os.homedir(), 'Ouijit', 'worktrees');
}

/**
 * Where automations keep their folders: `~/Ouijit/automations`, shared like
 * the worktrees. A dev build, or a test given its own worktrees, has its own
 * ouid, which would run the installed build's automations a second time, so
 * it keeps them in its own folder.
 */
export function getAutomationsRoot(): string {
  if (_automationsRoot) return _automationsRoot;
  if (_worktreesRoot) return path.join(path.dirname(_worktreesRoot), 'automations');
  const userData = getUserDataPath();
  if (/-dev-[0-9a-f]{8}$/.test(userData)) return path.join(userData, 'automations');
  return path.join(os.homedir(), 'Ouijit', 'automations');
}

/** Whether these automations are the installed build's, in the folder every build would otherwise share. */
export function automationsShared(): boolean {
  return getAutomationsRoot() === path.join(os.homedir(), 'Ouijit', 'automations');
}

export function setAutomationsRoot(p: string | null): void {
  _automationsRoot = p;
}

export function getUserDataPath(): string {
  if (_userDataPath) return _userDataPath;
  // CLI inherits this from the PTY environment — no --dev flag needed
  if (process.env.OUIJIT_USER_DATA) return process.env.OUIJIT_USER_DATA;
  return defaultUserDataPath();
}

export function getDbPath(): string {
  return path.join(getUserDataPath(), 'ouijit.db');
}

export function getCliCommandPath(): string {
  return SANDBOX_COMMAND.replace(/^~/, os.homedir());
}

/** ouid's own state: terminal records, saved screens and resume records. Private to the user. */
export function getOuidDir(): string {
  return privateDir(path.join(getUserDataPath(), 'ouid'));
}

/**
 * Where ouid's and the holders' sockets live. A socket path has to fit in
 * `sun_path`, 104 bytes on macOS, so a deep userData moves them under /tmp,
 * in a directory named for it.
 */
export function getOuidSocketDir(): string {
  const dir = socketDirFor(getUserDataPath());
  privateDir(path.dirname(dir));
  return privateDir(dir);
}

function socketDirFor(userData: string): string {
  const beside = path.join(userData, 'ouid', 'run');
  if (Buffer.byteLength(beside) <= 76) return beside;
  const hash = createHash('sha256').update(userData).digest('hex').slice(0, 12);
  return path.join(`/tmp/ouijit-${os.userInfo().uid}`, hash);
}

export function getOuidSocketPath(): string {
  return path.join(getOuidSocketDir(), 'ouid.sock');
}

/** The socket an ouid serving `userData` listens on, without creating anything. */
export function ouidSocketPathFor(userData: string): string {
  return path.join(socketDirFor(userData), 'ouid.sock');
}

/**
 * A directory only this user can enter. One that exists is tightened, and one
 * that is a symlink or another user's is refused: the sockets and resume
 * records in it are trusted for being there.
 */
export function privateDir(dir: string): string {
  fsSync.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = fsSync.lstatSync(dir);
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(`${dir} is not a directory`);
  if (stat.uid !== os.userInfo().uid) throw new Error(`${dir} belongs to another user`);
  if ((stat.mode & 0o777) !== 0o700) fsSync.chmodSync(dir, 0o700);
  return dir;
}

export function projectIconsDir(): string {
  return path.join(getUserDataPath(), 'project-icons');
}
