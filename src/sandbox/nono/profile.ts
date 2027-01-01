import * as os from 'node:os';
import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import { readFileSync, rmSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { NAMED_AGENT_IDS, NAMED_AGENTS, type NamedAgent, type NamedAgentId } from '../../agents/registry';
import { getLogger } from '../../logger';
import { getOuidDir, getOuidSocketDir, resolveBundledResourceDir } from '../../paths';

const execFileAsync = promisify(execFile);
const nonoLog = getLogger().scope('nono');

/** The name Ouijit's composed profile resolves under (`nono run --profile ouijit`). */
export const OUIJIT_PROFILE_NAME = 'ouijit';

/** By id rather than in the agent registry's order, so the profile written to the user's nono config stays the same. */
const SANDBOXED = NAMED_AGENT_IDS.filter((id) => NAMED_AGENTS[id].sandbox.inSharedProfile).sort();
const SANDBOXES = SANDBOXED.map((id) => NAMED_AGENTS[id].sandbox);

/**
 * nono agent packs the union profile inherits from, so any of these agents
 * authenticates and runs under one profile, with no per-task opt-in. These must
 * be pulled from nono's registry before the profile resolves;
 * `ensureUnionProfile` pulls any that are missing.
 */
const PROFILE_PACKAGES = SANDBOXES.map((sandbox) => sandbox.pack);

/**
 * Ouijit's composed sandbox profile. `extends` unions nono's per-agent packs
 * (filesystem grants, runtime groups, keychain access) so a task shell can run
 * any supported agent and authenticate through the OS keychain. `open_urls` is
 * the one field nono does not union across parents (it replaces rather than
 * appends), so the OAuth origins of these agents are merged here explicitly.
 *
 * Per-task grants (the worktree, the repo's git dir, the hook-server port) are
 * NOT in the profile — those are layered on as `nono run` flags at spawn time,
 * since they differ per task. This file is only the static, agent-facing half.
 */
const UNION_PROFILE = {
  meta: {
    name: OUIJIT_PROFILE_NAME,
    description:
      `Ouijit task sandbox: unions nono per-agent profiles (${SANDBOXED.join(', ')}) so any supported agent ` +
      'authenticates and runs in place on a task worktree. Ouijit layers the worktree and git grants on top at spawn time.',
  },
  extends: ['default', ...PROFILE_PACKAGES],
  workdir: { access: 'readwrite' },
  open_urls: {
    allow_origins: [...new Set(SANDBOXES.flatMap((sandbox) => sandbox.openOrigins))],
    allow_localhost: true,
  },
} as const;

/**
 * nono's config root. Mirrors nono's own resolution (`resolve_user_config_dir`
 * in nono-cli): `$XDG_CONFIG_HOME` when set to an absolute path, else
 * `~/.config`, plus `/nono`. nono also falls back to `~/.config` while the
 * XDG folder does not exist, so it has to be made before nono runs, and nono
 * has to be given the same variable. nono does NOT read a `$NONO_CONFIG` env var for
 * this (that name is only a wiring expansion variable), so Ouijit must not
 * honor one either — writing profiles under a root nono never reads makes
 * every sandboxed spawn fail profile resolution.
 */
function nonoConfigRoot(): string {
  const xdg = process.env.XDG_CONFIG_HOME;
  const base = xdg && path.isAbsolute(xdg) ? xdg : path.join(os.homedir(), '.config');
  return path.join(base, 'nono');
}

let ensured: Promise<void> | undefined;

/**
 * Ensure the union profile is installed and resolvable before a nono spawn:
 * install any missing agent packs it inherits, then write the profile JSON to
 * nono's profiles dir. Spawns at the same time share one install; a later one
 * looks again, since the packs are in the user's nono config and can go.
 * Rethrows on failure so `prepare` surfaces a clear reason.
 */
export function ensureUnionProfile(nonoPath: string): Promise<void> {
  ensured ??= oneAtATime(() => installUnionProfile(nonoPath)).finally(() => (ensured = undefined));
  return ensured;
}

/** The profile of an agent the shared one leaves out, to layer on a launch that runs it. */
export function ensureAgentProfile(nonoPath: string, id: NamedAgentId): Promise<string> {
  const { pack, openOrigins, firstRunFolders = [] }: NamedAgent['sandbox'] = NAMED_AGENTS[id].sandbox;
  const { open_urls } = UNION_PROFILE;
  const profile = {
    meta: { name: `${OUIJIT_PROFILE_NAME}-${id}` },
    extends: [pack],
    open_urls: { ...open_urls, allow_origins: [...new Set([...open_urls.allow_origins, ...openOrigins])] },
  };
  return oneAtATime(async () => {
    await ensurePacks(nonoPath, nonoConfigRoot(), [pack]);
    await writeProfile(profile);
    for (const folder of firstRunFolders) {
      await fs.mkdir(path.join(os.homedir(), folder), { recursive: true });
    }
    return profile.meta.name;
  });
}

let installing: Promise<unknown> = Promise.resolve();

/** Every install reads and rewrites the one lockfile. */
function oneAtATime<T>(install: () => Promise<T>): Promise<T> {
  const next = installing.then(install);
  installing = next.catch(() => undefined);
  return next;
}

/** The registry packs a profile inherits, through others of the user's, that are not installed. */
export async function missingPacks(profile: string, seen = new Set<string>()): Promise<string[]> {
  if (seen.has(profile)) return [];
  seen.add(profile);
  let parents: unknown;
  try {
    parents = (JSON.parse(await fs.readFile(profile, 'utf8')) as { extends?: unknown }).extends;
  } catch {
    return []; // Nono's own profile, or one it will say it cannot read.
  }
  const missing: string[] = [];
  for (const name of [parents].flat()) {
    if (typeof name !== 'string') continue;
    if (/^[^./~][^/]*\/[^/]+$/.test(name) && !name.endsWith('.json')) {
      if (!(await pathExists(path.join(nonoConfigRoot(), 'packages', name)))) missing.push(name);
    } else if (!name.includes('/')) {
      missing.push(...(await missingPacks(path.join(nonoProfilesDir(), `${name}.json`), seen)));
    }
  }
  return [...new Set(missing)];
}

/**
 * Install (or refresh) the union profile and the agent packs it inherits.
 * Exported for tests; runtime callers go through
 * `ensureUnionProfile`.
 */
export async function installUnionProfile(nonoPath: string): Promise<void> {
  await ensurePacks(nonoPath, nonoConfigRoot(), PROFILE_PACKAGES);
  await writeProfile(UNION_PROFILE);
}

/**
 * The two fields of nono's `packages/lockfile.json` Ouijit reads. Pack entries
 * are relocated opaquely (nono owns their shape); the only field Ouijit
 * touches inside an entry is `wiring_record`.
 */
interface NonoLockfile {
  lockfile_version: number;
  registry?: string;
  packages: Record<string, Record<string, unknown>>;
}

/**
 * Read a nono lockfile. `lockfile` is null when the file is absent (normal on
 * a fresh machine — nono treats a missing lockfile as empty) or when it is
 * corrupt. `corrupt` distinguishes the two: nono hard-errors on a lockfile it
 * cannot parse (including valid JSON of the wrong shape or one missing the
 * required `lockfile_version`), which blocks `nono pull` itself — so a corrupt
 * file must be rewritten, not just ignored.
 */
async function readLockfile(file: string): Promise<{ lockfile: NonoLockfile | null; corrupt: boolean }> {
  let raw: string;
  try {
    raw = await fs.readFile(file, 'utf8');
  } catch {
    return { lockfile: null, corrupt: false };
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    // nono requires lockfile_version (no serde default) and packages must be
    // an object; anything else is as fatal to nono as unparseable JSON.
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new Error('lockfile is not a JSON object');
    }
    const candidate = parsed as NonoLockfile;
    if (typeof candidate.lockfile_version !== 'number') {
      throw new Error('lockfile has no numeric lockfile_version');
    }
    const packages = candidate.packages;
    if (packages !== undefined && (typeof packages !== 'object' || packages === null || Array.isArray(packages))) {
      throw new Error('lockfile packages is not an object');
    }
    return { lockfile: { ...candidate, packages: packages ?? {} }, corrupt: false };
  } catch (error) {
    nonoLog.warn('corrupt nono lockfile; it will be rewritten', {
      file,
      error: error instanceof Error ? error.message : String(error),
    });
    return { lockfile: null, corrupt: true };
  }
}

/** Write a lockfile atomically (tmp + rename), matching nono's own writer. */
async function writeLockfile(file: string, lockfile: NonoLockfile): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  // Distinct suffix from nono's own `lockfile.json.tmp` so a concurrent
  // `nono pull` can't collide with this write.
  const tmp = `${file}.ouijit-tmp`;
  await fs.writeFile(tmp, `${JSON.stringify(lockfile, null, 2)}\n`, 'utf8');
  await fs.rename(tmp, file);
}

/**
 * Ensure every inherited agent pack is installed under the config root.
 *
 * "Installed" means the pack directory exists AND `packages/lockfile.json`
 * has an entry for it — nono's `verify_profile_packs` hard-errors on every
 * real `nono run` when a pack directory has no lockfile entry, and profile
 * resolution fails when the directory itself is missing. A bare directory
 * copy is therefore never sufficient.
 *
 * Missing packs are installed as a matched pair from the tree Ouijit bundles
 * under `share/nono/packages` (the pack directory plus its vendored lockfile
 * entry, merged into the runtime lockfile), so the first sandboxed spawn
 * needs no network. The vendored entry is the verbatim output of a real
 * `nono pull` at vendor time — artifact digests and the Sigstore trust bundle
 * still verify offline against nono's compiled-in root. Only when no bundled
 * copy exists (dev / unpackaged builds) does this fall back to pulling from
 * nono's registry. Packs are platform-independent JSON, so the bundled tree
 * is valid on every OS.
 */
async function ensurePacks(nonoPath: string, root: string, packs: readonly string[]): Promise<void> {
  const packagesDir = path.join(root, 'packages');
  const lockfilePath = path.join(packagesDir, 'lockfile.json');
  const { lockfile, corrupt } = await readLockfile(lockfilePath);

  const missing: string[] = [];
  for (const pack of packs) {
    const locked = lockfile?.packages[pack] !== undefined;
    if (!locked || !(await pathExists(path.join(packagesDir, pack)))) missing.push(pack);
  }
  if (missing.length === 0) return;

  const bundled = resolveBundledResourceDir('share', 'nono', 'packages');
  const bundledLockfile = bundled ? (await readLockfile(path.join(bundled, 'lockfile.json'))).lockfile : null;

  // Merge vendored entries into the user's existing lockfile (never clobber
  // packs they pulled themselves). When creating it fresh, inherit the
  // version/registry from the vendored file, which came from the same pinned
  // nono binary Ouijit ships; without one (dev builds healing a corrupt file),
  // fall back to the pinned binary's LOCKFILE_VERSION — nono never validates
  // the number beyond bumping 0, so any real version parses fine.
  const merged: NonoLockfile = lockfile ?? {
    lockfile_version: bundledLockfile?.lockfile_version ?? 4,
    registry: bundledLockfile?.registry,
    packages: {},
  };

  let mergedDirty = false;
  const toPull: string[] = [];
  for (const pack of missing) {
    const entry = bundledLockfile?.packages[pack];
    const bundledPack = bundled ? path.join(bundled, pack) : null;
    if (!entry || !bundledPack || !(await pathExists(bundledPack))) {
      toPull.push(pack);
      continue;
    }
    nonoLog.info('installing bundled nono agent pack', { pack });
    const dest = path.join(packagesDir, pack);
    // Replace any stale directory so the files always match the entry's
    // digests — a mismatched pair fails nono's tamper check.
    await fs.rm(dest, { recursive: true, force: true });
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.cp(bundledPack, dest, { recursive: true });
    // The copy performs none of `nono pull`'s wiring, so an empty record is
    // the honest state (verify never reads it).
    merged.packages[pack] = { ...entry, wiring_record: [] };
    mergedDirty = true;
  }

  // Write before any pulls: `nono pull` reads and rewrites the lockfile
  // itself, so it must see the merged entries rather than race them. A corrupt
  // file is rewritten even with nothing merged — `nono pull` hard-errors on a
  // lockfile it cannot parse, so leaving it in place would block the fallback.
  if (mergedDirty || corrupt) await writeLockfile(lockfilePath, merged);

  if (toPull.length > 0) await fs.mkdir(packagesDir, { recursive: true });
  for (const pack of toPull) {
    nonoLog.info('pulling nono agent pack', { pack });
    try {
      await execFileAsync(nonoPath, ['pull', pack]);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      nonoLog.error('failed to pull nono agent pack', { pack, error: message });
      throw new Error(`Could not install the nono agent profile '${pack}' (needed for sandboxing): ${message}`);
    }
  }
}

/** Whether a path exists, without throwing. */
async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

/** nono accepts letters, digits and hyphens in a profile name. */
export function projectProfileName(projectPath: string): string {
  const slug = path
    .basename(projectPath)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const hash = createHash('sha1').update(projectPath).digest('hex').slice(0, 6);
  return `${OUIJIT_PROFILE_NAME}-${slug ? `${slug}-` : ''}${hash}`;
}

/**
 * The project's own profile, written once as one that only extends Ouijit's
 * and never touched again: from then on it is the user's file.
 */
export async function ensureProjectProfile(projectPath: string): Promise<string> {
  const { file, stub } = projectProfileStub(projectPath);
  await fs.mkdir(path.dirname(file), { recursive: true });
  try {
    await fs.writeFile(file, stub, { encoding: 'utf8', flag: 'wx' });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  return file;
}

function projectProfileStub(projectPath: string): { file: string; stub: string } {
  const name = projectProfileName(projectPath);
  const stub = { meta: { name }, extends: [OUIJIT_PROFILE_NAME] };
  return { file: path.join(nonoProfilesDir(), `${name}.json`), stub: `${JSON.stringify(stub, null, 2)}\n` };
}

/** Remove a profile `ensureProjectProfile` wrote, unless the user has changed it since. */
export function removeUntouchedProjectProfile(projectPath: string): void {
  const { file, stub } = projectProfileStub(projectPath);
  try {
    if (readFileSync(file, 'utf8') === stub) rmSync(file);
  } catch {
    // Already gone, or unreadable: either way, nothing of Ouijit's to remove.
  }
}

/** Denies a checkout's git hooks to a sandbox that is granted the checkout itself. */
export function ensureHooksGuardProfile(checkout: string): Promise<string> {
  const hooks = path.join(checkout, '.git', 'hooks');
  return ensureGuardProfile('hooks-guard', checkout, [hooks, `${hooks}/**`]);
}

/**
 * Denies ouid's own files, whatever the project's profile grants: the secret
 * its socket asks for, the terminals' tokens, and the sockets themselves,
 * which can be under /tmp, where a sandbox may otherwise put its own in place.
 */
export function ensureOuidGuardProfile(): Promise<string> {
  const ouidDir = getOuidDir();
  const socketDir = getOuidSocketDir();
  const beside = socketDir.startsWith(ouidDir + path.sep);
  return ensureGuardProfile('ouid-guard', ouidDir, beside ? [ouidDir] : [ouidDir, path.dirname(socketDir)]);
}

/**
 * Denies the user's other terminals, which nono's profiles let a sandbox write
 * to. Seatbelt marks one made inside the sandbox with an extension, so `script`
 * and the like still work. The sandbox's own is made by nono, outside it: what
 * runs there has it open already, and can open /dev/tty, but not its name.
 */
export async function ensureTerminalsGuardProfile(): Promise<string> {
  const name = `${OUIJIT_PROFILE_NAME}-terminals-guard`;
  const others = '(require-all (regex #"^/dev/ttys[0-9]+$") (require-not (extension "com.apple.sandbox.pty")))';
  // Not file-read-metadata, which ttyname(3) needs.
  await writeProfile({ meta: { name }, unsafe_macos_seatbelt_rules: [`(deny file-read-data file-write* ${others})`] });
  return name;
}

/**
 * A profile that takes back part of what another grants, where no narrower
 * grant can. Layered on with `--extends`, which takes a profile name rather
 * than a path. Seatbelt only: Landlock cannot deny inside a grant, and nono
 * refuses to start rather than leave such a deny unenforced.
 */
async function ensureGuardProfile(kind: string, of: string, deny: string[]): Promise<string> {
  const name = `${OUIJIT_PROFILE_NAME}-${kind}-${createHash('sha1').update(of).digest('hex').slice(0, 10)}`;
  await writeProfile({ meta: { name }, filesystem: { deny } });
  return name;
}

export function nonoProfilesDir(): string {
  return path.join(nonoConfigRoot(), 'profiles');
}

/** Write one of Ouijit's profiles, skipping the write when the file already matches. */
async function writeProfile(profile: { meta: { name: string } } & Record<string, unknown>): Promise<void> {
  const file = path.join(nonoProfilesDir(), `${profile.meta.name}.json`);
  const desired = `${JSON.stringify(profile, null, 2)}\n`;

  try {
    if ((await fs.readFile(file, 'utf8')) === desired) return;
  } catch {
    // Absent or unreadable — fall through and (re)write it.
  }
  await fs.mkdir(nonoProfilesDir(), { recursive: true });
  // Another terminal's nono may be reading it.
  const written = `${file}.${randomBytes(4).toString('hex')}`;
  await fs.writeFile(written, desired, 'utf8');
  await fs.rename(written, file);
  nonoLog.info('wrote nono profile', { file });
}
