/**
 * Starting ouid so that it outlives the app.
 *
 * On macOS a child keeps its parent app's coalition whatever setsid does, and
 * macOS can end the whole coalition when the app quits; only launchd starts a
 * process in a coalition of its own. So ouid runs as a launchd job,
 * bootstrapped from a plist under a label keyed by its userData. On Linux it
 * is a unit of the user's systemd manager where there is one. Elsewhere, and
 * for tests, it is a detached child.
 */

import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { APP_SLUG, OUID_ID } from '../appIdentity';

const execFileAsync = promisify(execFile);

export const OUID_LABEL = OUID_ID;

export interface LaunchSpec {
  program: string;
  args: string[];
  logPath: string;
  env?: Record<string, string>;
}

/**
 * Descriptors past stdio this process holds without close-on-exec, as Electron leaves those it was
 * started with. libuv on Linux forks without closing them, where macOS's posix_spawn does, so ouid
 * would hold a launcher's pipes open for as long as it runs, and whatever waits on them, such as
 * Playwright, waits forever.
 */
function inheritable(): number[] {
  if (process.platform !== 'linux') return [];
  return fs
    .readdirSync('/proc/self/fd')
    .map(Number)
    .filter((fd) => {
      if (fd <= 2) return false;
      try {
        const flags = /^flags:\s*(\d+)/m.exec(fs.readFileSync(`/proc/self/fdinfo/${fd}`, 'utf8'))?.[1];
        return flags !== undefined && (parseInt(flags, 8) & O_CLOEXEC) === 0;
      } catch {
        return false;
      }
    });
}

/** ouid's stdout and stderr, where a crash before its own log is open ends up. */
export function ouidOutputPath(ouidDir: string): string {
  return path.join(ouidDir, 'ouid.out.log');
}

const OUTPUT_CAP_BYTES = 2_000_000;

/** Moves an output log aside once it passes its cap, keeping one previous file. Call before it is opened. */
export function capOutput(file: string): void {
  const size = fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0;
  if (size > OUTPUT_CAP_BYTES) fs.renameSync(file, `${file}.1`);
}

const O_CLOEXEC = 0o2000000;

export function spawnDetached(spec: LaunchSpec): number | undefined {
  capOutput(spec.logPath);
  const log = fs.openSync(spec.logPath, 'a', 0o600);
  const passed = inheritable();
  const nothing = passed.length ? fs.openSync('/dev/null', 'r') : -1;
  const beyond = Array.from({ length: passed.length ? Math.max(...passed) - 2 : 0 }, (_, i) =>
    passed.includes(i + 3) ? nothing : ('ignore' as const),
  );
  const child = spawn(spec.program, spec.args, {
    detached: true,
    stdio: ['ignore', log, log, ...beyond],
    env: spec.env ?? (process.env as Record<string, string>),
  });
  fs.closeSync(log);
  if (nothing >= 0) fs.closeSync(nothing);
  child.unref();
  return child.pid;
}

function escape(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function plistValue(value: unknown, indent: string): string {
  if (typeof value === 'string') return `${indent}<string>${escape(value)}</string>`;
  if (typeof value === 'number') return `${indent}<integer>${value}</integer>`;
  if (typeof value === 'boolean') return `${indent}<${value}/>`;
  if (Array.isArray(value)) {
    return [`${indent}<array>`, ...value.map((v) => plistValue(v, `${indent}  `)), `${indent}</array>`].join('\n');
  }
  const entries = Object.entries(value as Record<string, unknown>);
  return [
    `${indent}<dict>`,
    ...entries.flatMap(([key, v]) => [`${indent}  <key>${escape(key)}</key>`, plistValue(v, `${indent}  `)]),
    `${indent}</dict>`,
  ].join('\n');
}

/**
 * The job: kept alive only after a failed exit, which is how ouid asks to be
 * started again after an update; its holders, in its process group, are
 * abandoned rather than killed when it stops.
 */
export function ouidPlist(job: Record<string, unknown>): string {
  return plistDocument({
    KeepAlive: { SuccessfulExit: false },
    AbandonProcessGroup: true,
    ProcessType: 'Interactive',
    ThrottleInterval: 2,
    ...job,
  });
}

export function plistDocument(value: Record<string, unknown>): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    plistValue(value, ''),
    '</plist>',
    '',
  ].join('\n');
}

function domain(): string {
  return `gui/${os.userInfo().uid}`;
}

export function localLabel(userData: string): string {
  return `${OUID_LABEL}.${createHash('sha256').update(userData).digest('hex').slice(0, 8)}`;
}

export function loginAgentPath(label: string): string {
  return path.join(os.homedir(), 'Library', 'LaunchAgents', `${label}.plist`);
}

/** `atLogin`: launchd starts it as it loads the plist, which it does at login from `~/Library/LaunchAgents`. */
export function jobPlist(label: string, spec: LaunchSpec, atLogin: boolean): string {
  return ouidPlist({
    Label: label,
    ProgramArguments: [spec.program, ...spec.args],
    RunAtLoad: atLogin,
    StandardOutPath: spec.logPath,
    StandardErrorPath: spec.logPath,
    ...(spec.env && { EnvironmentVariables: spec.env }),
  });
}

/**
 * Writes the job's plist and starts it. A job launchd already has from the
 * same plist is only kickstarted, which leaves one that is running alone;
 * any other is booted out first, since launchd keeps the plist it loaded.
 */
export async function startJob(label: string, spec: LaunchSpec, plist: string, atLogin = false): Promise<void> {
  const contents = jobPlist(label, spec, atLogin);
  const unchanged = fs.existsSync(plist) && fs.readFileSync(plist, 'utf8') === contents && (await jobLoaded(label));
  if (!unchanged) {
    fs.mkdirSync(path.dirname(plist), { recursive: true, mode: 0o700 });
    fs.writeFileSync(plist, contents, { mode: 0o600 });
    await bootoutJob(label);
    capOutput(spec.logPath);
    await execFileAsync('/bin/launchctl', ['bootstrap', domain(), plist]);
  }
  await kickstartJob(label);
}

export async function kickstartJob(label: string): Promise<void> {
  // kickstart waits for the job to run, and a job launchd cannot spawn never does.
  await execFileAsync('/bin/launchctl', ['kickstart', `${domain()}/${label}`], { timeout: 5000 });
}

export async function bootoutJob(label: string): Promise<void> {
  await execFileAsync('/bin/launchctl', ['bootout', `${domain()}/${label}`]).catch(() => undefined);
}

/**
 * One per user data and command line, so starting it again while it runs is a no-op, as a kickstart is. Not one
 * per user data alone: a stopped unit whose holders still run keeps its definition, and its name, until they end.
 */
export function unitName(userData: string, spec: LaunchSpec): string {
  const command = createHash('sha256')
    .update(JSON.stringify([spec.program, ...spec.args]))
    .digest('hex')
    .slice(0, 8);
  return `${APP_SLUG}-ouid-${localLabel(userData).split('.').at(-1)}-${command}.service`;
}

/**
 * Starts ouid as a unit of the user's systemd manager, as launchd runs it on a Mac: outside the scope Chromium
 * puts the app in, which systemd-oomd kills as a whole, and started again after a failed exit. KillMode=process:
 * its holders stay when it stops. False where there is no user manager to run it.
 */
export async function startUnit(name: string, spec: LaunchSpec): Promise<boolean> {
  capOutput(spec.logPath);
  const env = Object.entries(spec.env ?? process.env).flatMap(([key, value]) =>
    value === undefined ? [] : [`--setenv=${key}=${value}`],
  );
  const run = [
    '--user',
    '--quiet',
    '--collect',
    `--unit=${name}`,
    '-p',
    'KillMode=process',
    '-p',
    'Restart=on-failure',
    '-p',
    'RestartSec=2',
    '-p',
    `StandardOutput=append:${spec.logPath}`,
    '-p',
    `StandardError=append:${spec.logPath}`,
    ...env,
    '--',
    spec.program,
    ...spec.args,
  ];
  try {
    await execFileAsync('systemd-run', run, { timeout: 10_000 });
    return true;
  } catch {
    // A unit of this name already loaded: running, or stopped with holders left in it.
  }
  try {
    await execFileAsync('systemctl', ['--user', 'start', name], { timeout: 10_000 });
    return true;
  } catch {
    return false;
  }
}

export async function jobLoaded(label: string): Promise<boolean> {
  try {
    await execFileAsync('/bin/launchctl', ['print', `${domain()}/${label}`]);
    return true;
  } catch {
    return false;
  }
}
