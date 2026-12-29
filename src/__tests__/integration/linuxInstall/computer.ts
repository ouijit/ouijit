import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { expect } from 'vitest';
import { writeFakeExecutable } from '../../fakeExecutable';
import { findTool } from '../../findTool';

export const SCRIPT = path.resolve(__dirname, '../../../../website/public/install.sh');
const SHELL = findTool('dash') ?? 'sh';
export const REAL_PATH = process.env.PATH ?? '';

export interface Run {
  code: number | null;
  output: string;
}

/** A computer to install on: a home, what is outside it, and the programs that say what kind of system it is. */
export class Computer {
  readonly root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-install-')));
  readonly home = path.join(this.root, 'home');
  readonly system = path.join(this.root, 'system');
  readonly bin = path.join(this.root, 'bin');
  readonly app = path.join(this.home, '.local/share/ouijit');
  readonly command = path.join(this.home, '.local/bin/ouijit');
  readonly menuEntry = path.join(this.home, '.local/share/applications/ouijit.desktop');
  readonly profile = path.join(
    this.system,
    `etc/apparmor.d/ouijit-${createHash('sha256').update(this.app).digest('hex').slice(0, 12)}`,
  );
  readonly env: Record<string, string>;
  private readonly processes: ChildProcess[] = [];

  constructor(server: string) {
    for (const dir of [this.home, this.bin, path.join(this.system, 'proc'), path.dirname(this.profile)])
      fs.mkdirSync(dir, { recursive: true });
    // The computer running the tests may have the AUR package.
    this.fake('pacman', 'exit 1');
    // It has not loaded a profile for this home, so answers as if each one asked after were loaded.
    this.fake('aa-exec', 'exit 0');
    this.env = {
      HOME: this.home,
      PATH: `${this.bin}:${REAL_PATH}`,
      SHELL: '/bin/bash',
      OUIJIT_INSTALL_BASE: server,
      OUIJIT_INSTALL_SYSROOT: this.system,
    };
  }

  fake(name: string, body: string): void {
    writeFakeExecutable(path.join(this.bin, name), `#!/bin/sh\n${body}\n`);
  }

  kernelSetting(name: string, value: number): void {
    const file = path.join(this.system, 'proc/sys', name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${value}\n`);
  }

  /** Opens an app, where the script looks for what is running. */
  open(executable: string, argv0 = executable): void {
    const child = spawn(executable, [], { stdio: 'ignore', argv0 });
    this.processes.push(child);
    fs.symlinkSync(`/proc/${child.pid}`, path.join(this.system, 'proc', String(child.pid)));
  }

  /** One of Chromium's helpers, which writes its arguments over as a single one. */
  openHelper(executable: string): void {
    this.open(executable, `${executable} --type=zygote --no-sandbox`);
  }

  /** Opens a terminal's holder, running from the background server's folder, for the app whose resources these are. */
  openHolder(owner?: string): void {
    const holder = path.join(this.home, '.config/ouijit/ouid/install/1.0.0/bin/ouijit-holder');
    fs.mkdirSync(path.dirname(holder), { recursive: true });
    // One that is ending can't be written into.
    fs.rmSync(holder, { force: true });
    fs.copyFileSync(path.join(this.app, 'current/ouijit'), holder);
    fs.chmodSync(holder, 0o755);
    if (owner) fs.writeFileSync(path.join(this.home, '.config/ouijit/ouid/owner'), `${owner}\n`);
    this.open(holder);
  }

  quitAll(): void {
    for (const child of this.processes.splice(0)) {
      child.kill('SIGKILL');
      fs.rmSync(path.join(this.system, 'proc', String(child.pid)));
    }
  }

  /**
   * `curl … | sh`, with no terminal unless there are `answers`, typed one for
   * each question asked, after `beforeAnswer`.
   */
  run({
    args = [],
    answers,
    env = {},
    script = SCRIPT,
    beforeAnswer = () => {},
  }: {
    args?: string[];
    answers?: string[];
    env?: Record<string, string>;
    script?: string;
    beforeAnswer?: () => void;
  } = {}): Promise<Run> {
    // `script` runs what it is given in $SHELL, whose startup files would change PATH first.
    const piped = `cat '${script}' | SHELL='${this.env.SHELL}' ${SHELL} -s -- ${args.join(' ')}`;
    const [file, argv] = answers ? ['script', ['-qefc', piped, '/dev/null']] : ['/bin/sh', ['-c', piped]];
    const child = spawn(file, argv, {
      env: { ...this.env, SHELL: '/bin/sh', ...env },
      cwd: this.root,
      // A session of its own has no terminal to ask in.
      detached: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let output = '';
    let asked = 0;
    const read = (chunk: Buffer) => {
      output += chunk;
      while (answers && asked < (output.match(/\[(Y\/n|y\/N)\] /g)?.length ?? 0)) {
        beforeAnswer();
        child.stdin.write(`${answers[asked++] ?? 'n'}\n`);
      }
    };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    if (!answers) child.stdin.end();
    return new Promise((resolve) =>
      child.on('close', (code) => {
        if (answers && asked !== answers.length) output += `\n${answers.length} answers for ${asked} questions`;
        resolve({ code, output: output.replaceAll('\r\n', '\n') });
      }),
    );
  }

  /** The version that opens, if its folder is whole. */
  async installed(): Promise<string | null> {
    const link = path.join(this.app, 'current');
    if (!fs.lstatSync(link, { throwIfNoEntry: false })) return null;
    // `old-` is a whole copy of the version an install is replacing with itself.
    const version = path.basename(fs.readlinkSync(link)).replace(/^old-/, '');
    for (const name of ['.checked', 'resources/ouid/ouid.cjs', 'resources/app/icon.png'])
      expect(fs.existsSync(path.join(link, name)), `${name} of ${version}`).toBe(true);
    expect(fs.readFileSync(path.join(link, 'version-of-app'), 'utf8')).toBe(version);
    return version;
  }

  remove(): void {
    this.quitAll();
    fs.rmSync(this.root, { recursive: true, force: true });
  }
}

/** Every path under a folder, with its mode and contents. */
export function contents(dir: string): Record<string, string> {
  return Object.fromEntries(
    fs.readdirSync(dir, { recursive: true, withFileTypes: true }).map((entry) => {
      const file = path.join(entry.parentPath, entry.name);
      const what = entry.isSymbolicLink()
        ? fs.readlinkSync(file)
        : entry.isDirectory()
          ? 'folder'
          : createHash('sha256').update(fs.readFileSync(file)).digest('hex');
      return [path.relative(dir, file), `${fs.lstatSync(file).mode.toString(8)} ${what}`];
    }),
  );
}
