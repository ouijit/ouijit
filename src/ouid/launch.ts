/**
 * Starting ouid so that it outlives the app.
 *
 * On macOS a child keeps its parent app's coalition whatever setsid does, and
 * macOS can end the whole coalition when the app quits; only launchd starts a
 * process in a coalition of its own. So ouid runs as a launchd job: from the
 * app bundle through SMAppService when packaged, or bootstrapped from a plist
 * under a label of its own in dev. Elsewhere, and for tests, it is a detached
 * child.
 */

import { execFile, spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const OUID_LABEL = 'com.ouijit.ouid';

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

/**
 * Switches every ouid runs with. Chromium sandboxes its GPU and network
 * helpers to the main bundle of the process that starts them, and ouid's is
 * the background helper's, nested inside the app; a sandboxed helper then
 * cannot see `ouijit Helper.app` beside it, Electron's lookup for it fails, and
 * Chromium aborts ouid after three such failures. ouid loads no web content,
 * which is all that sandbox exists to contain. On Linux Chromium aborts at
 * launch without it unless chrome-sandbox is setuid root.
 */
export const OUID_SWITCHES = ['--ouid', '--no-sandbox'];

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

/**
 * Where a packaged Mac app keeps ouid's own bundle, relative to the app's.
 * Electron finds the app it belongs to by the " Helper" its name ends in, and
 * a bundle of its own keeps macOS from taking ouid for the app.
 */
export function ouidHelperProgram(appName: string): string {
  const name = `${appName} Background Helper`;
  return `Contents/Frameworks/${name}.app/Contents/MacOS/${name}`;
}

/** The program launchd runs for a job, as it has it now, which an update can leave behind the bundle's plist. */
export async function jobProgram(label: string): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync('/bin/launchctl', ['print', `${domain()}/${label}`]);
    return /^\s*program = (.+)$/m.exec(stdout)?.[1]?.trim();
  } catch {
    return undefined;
  }
}

function domain(): string {
  return `gui/${os.userInfo().uid}`;
}

/** Bootstrap a job from a plist in `dir`, replacing one already there under the label, and start it. */
export async function bootstrapJob(label: string, spec: LaunchSpec, dir: string): Promise<void> {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const plist = path.join(dir, `${label}.plist`);
  fs.writeFileSync(
    plist,
    ouidPlist({
      Label: label,
      ProgramArguments: [spec.program, ...spec.args],
      RunAtLoad: false,
      StandardOutPath: spec.logPath,
      StandardErrorPath: spec.logPath,
      ...(spec.env && { EnvironmentVariables: spec.env }),
    }),
    { mode: 0o600 },
  );
  await bootoutJob(label);
  capOutput(spec.logPath);
  await execFileAsync('/bin/launchctl', ['bootstrap', domain(), plist]);
  await kickstartJob(label);
}

export async function kickstartJob(label: string): Promise<void> {
  // kickstart waits for the job to run, and a job launchd cannot spawn never does.
  await execFileAsync('/bin/launchctl', ['kickstart', `${domain()}/${label}`], { timeout: 5000 });
}

export async function bootoutJob(label: string): Promise<void> {
  await execFileAsync('/bin/launchctl', ['bootout', `${domain()}/${label}`]).catch(() => undefined);
}

export async function jobLoaded(label: string): Promise<boolean> {
  try {
    await execFileAsync('/bin/launchctl', ['print', `${domain()}/${label}`]);
    return true;
  } catch {
    return false;
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Gets ouid out of the bundle an update is about to replace. It waits for chat
 * turns to end and exits for good, then its launch agent is unregistered, so
 * launchd cannot start it again from a bundle half swapped, and the new app
 * registers the new bundle's afresh, as SMAppService asks after the program or
 * its plist changes. Unregistering does not wait for the job to go, and
 * Squirrel swaps the bundle once the app alone has exited, so this waits for
 * ouid itself.
 */
export async function stopOuidForInstall(steps: {
  pid: number | undefined;
  stop: () => Promise<void>;
  unregister: () => void;
  timeoutMs?: number;
}): Promise<void> {
  await steps.stop();
  steps.unregister();
  const deadline = Date.now() + (steps.timeoutMs ?? 10_000);
  while (steps.pid && alive(steps.pid) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
