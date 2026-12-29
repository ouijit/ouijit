import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { lock } from '../../../updates/linux';
import { usersOf } from '../../../utils/processes';
import { findTool } from '../../findTool';
import { Computer, contents, REAL_PATH, SCRIPT } from './computer';
import { packagedApp, serveReleases, type ReleaseServer } from './releases';

describe.skipIf(process.platform !== 'linux' || process.arch !== 'x64')('the install script', () => {
  let releases: string;
  let server: ReleaseServer;
  let computer: Computer;
  const made: Computer[] = [];

  function newComputer(): Computer {
    const one = new Computer(server.url);
    made.push(one);
    return one;
  }

  const archivesAsked = () => server.requests.filter((url) => url.endsWith('.tar.xz'));

  beforeAll(async () => {
    releases = fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-releases-'));
    server = await serveReleases(releases);
  });
  afterAll(async () => {
    await server.close();
    fs.rmSync(releases, { recursive: true, force: true });
  });
  beforeEach(() => {
    server.publish('1.0.0');
    server.requests.length = 0;
    computer = newComputer();
  });
  afterEach(() => {
    for (const one of made.splice(0)) one.remove();
  });

  test('installs with no terminal, asking nothing, and leaves shell startup files alone', async () => {
    fs.writeFileSync(path.join(computer.home, '.bashrc'), '# mine\n');
    const { code, output } = await computer.run();
    expect(output).toContain('Installed Ouijit 1.0.0');
    expect(code).toBe(0);
    expect(await computer.installed()).toBe('1.0.0');
    expect(output).toContain('export PATH="$HOME/.local/bin:$PATH"');
    expect(fs.readFileSync(path.join(computer.home, '.bashrc'), 'utf8')).toBe('# mine\n');

    expect(fs.realpathSync(computer.command)).toBe(path.join(computer.app, 'versions/1.0.0/ouijit'));
    const entry = fs.readFileSync(computer.menuEntry, 'utf8');
    expect(entry).toContain('\nName=Ouijit\n');
    expect(entry).toContain(`\nExec="${computer.app}/current/ouijit" %U\n`);
    const icon = path.join(computer.home, '.local/share/icons/hicolor/512x512/apps/ouijit.png');
    expect(fs.readFileSync(icon, 'utf8')).toBe('icon');
    expect(JSON.parse(fs.readFileSync(path.join(computer.app, 'install.json'), 'utf8'))).toEqual({
      schema: 1,
      app: 'ouijit',
      files: [computer.command, computer.menuEntry, icon],
      startupFiles: [],
    });

    const built = contents(path.join(releases, 'packaged/1.0.0/ouijit-linux-x64'));
    const { '.checked': stamp, ...unpacked } = contents(path.join(computer.app, 'versions/1.0.0'));
    expect(stamp).toBeDefined();
    expect(unpacked).toEqual(built);
    expect(fs.readdirSync(computer.app).sort()).toEqual(['.lock', 'current', 'install.json', 'versions']);
  });

  test('puts the menu entry where XDG_DATA_HOME says, and the app where its AppArmor profile looks', async () => {
    const data = path.join(computer.root, 'data');
    expect((await computer.run({ env: { XDG_DATA_HOME: data } })).code).toBe(0);
    expect(fs.existsSync(path.join(data, 'applications/ouijit.desktop'))).toBe(true);
    expect(await computer.installed()).toBe('1.0.0');
  });

  test('stops before the download, changing nothing, where it cannot install', async () => {
    const refusals: [string, RegExp, (on: Computer) => unknown][] = [
      [
        'ARM',
        /x64 processor, and this one is aarch64/,
        (on) => on.fake('uname', '[ "$1" = -m ] && echo aarch64 || echo Linux'),
      ],
      ['musl', /glibc/, (on) => on.fake('getconf', 'exit 1')],
      ['macOS', /is for Linux/, (on) => on.fake('uname', 'echo Darwin')],
      ['root', /not as root/, (on) => on.fake('id', 'echo 0')],
      ['no room', /MB free/, (on) => on.fake('df', 'echo header; echo "disk 100 90 10 90% /"')],
      [
        'a home it cannot write into a menu entry',
        /character/,
        (on) => {
          on.env.HOME = path.join(on.root, 'ho$me');
          fs.mkdirSync(on.env.HOME);
        },
      ],
      [
        'no user namespaces',
        /user namespaces.*setting user\.max_user_namespaces above 0/,
        (on) => on.kernelSetting('user/max_user_namespaces', 0),
      ],
      [
        'no user namespaces, Debian',
        /user namespaces.*setting kernel\.unprivileged_userns_clone above 0/,
        (on) => on.kernelSetting('kernel/unprivileged_userns_clone', 0),
      ],
      [
        'AppArmor, and no terminal',
        /sudo apparmor_parser -r.*no terminal/s,
        (on) => on.kernelSetting('kernel/apparmor_restrict_unprivileged_userns', 1),
      ],
      [
        'the deb, and no terminal',
        /no longer maintained.*no terminal/s,
        (on) => on.fake('dpkg-query', 'echo install ok installed'),
      ],
      ['the AUR package, and no terminal', /no longer maintained.*no terminal/s, (on) => on.fake('pacman', 'exit 0')],
      [
        'an unzipped copy, and no terminal',
        /a copy at/,
        (on) => packagedApp(path.join(on.home, '.local/share'), '0.9.0'),
      ],
      [
        'a folder of someone else’s',
        /did not make it/,
        (on) => {
          fs.mkdirSync(on.app, { recursive: true });
          fs.writeFileSync(path.join(on.app, 'notes'), 'mine');
        },
      ],
    ];
    for (const tool of ['curl', 'xz', 'sha256sum', 'flock']) {
      refusals.push([
        `no ${tool}`,
        new RegExp(`this needs ${tool}\\.`),
        (on) => {
          // Every other program, from a folder without this one.
          for (const dir of REAL_PATH.split(':')
            .reverse()
            .filter((dir) => fs.existsSync(dir)))
            for (const name of fs.readdirSync(dir)) {
              if (name === tool || ['dpkg-query', 'pacman'].includes(name)) continue;
              fs.rmSync(path.join(on.bin, name), { force: true });
              fs.symlinkSync(path.join(dir, name), path.join(on.bin, name));
            }
          on.env.PATH = on.bin;
        },
      ]);
    }
    await Promise.all(
      refusals.map(async ([name, message, arrange]) => {
        const on = newComputer();
        arrange(on);
        const before = contents(on.home);
        const { code, output } = await on.run();
        expect(output, name).toMatch(message);
        expect(code, name).toBe(1);
        expect(contents(on.home), name).toEqual(before);
      }),
    );
    expect(archivesAsked()).toEqual([]);
  });

  test('says when no release can be installed yet, and does nothing from a script cut off part way', async () => {
    const empty = await serveReleases(path.join(releases, 'none'));
    const { code, output } = await computer.run({ env: { OUIJIT_INSTALL_BASE: empty.url } });
    await empty.close();
    expect(code).toBe(1);
    expect(output).toContain('no release of Ouijit this script can install yet');

    const whole = fs.readFileSync(SCRIPT, 'utf8').trimEnd();
    const lastLine = whole.length - whole.lastIndexOf('\n');
    const cuts = [0.25, 0.5, 0.9].map((part) => Math.floor(whole.length * part));
    for (let missing = 1; missing < lastLine; missing++) cuts.push(whole.length - missing);
    server.requests.length = 0;
    await Promise.all(
      cuts.map(async (length) => {
        const on = newComputer();
        const script = path.join(on.root, 'cut.sh');
        fs.writeFileSync(script, whole.slice(0, length));
        await on.run({ script });
        expect(contents(on.home), `cut at ${length} of ${whole.length}`).toEqual({});
      }),
    );
    expect(server.requests).toEqual([]);
  });

  test('keeps the installed version when a newer one is damaged or cannot start, and says why', async () => {
    await computer.run();
    const before = contents(computer.app);
    const unchanged = async () => {
      expect(await computer.installed()).toBe('1.0.0');
      expect(contents(computer.app)).toEqual(before);
    };

    const { archive, manifest } = server.publish('1.1.0');
    const whole = fs.readFileSync(archive);
    const damaged = Buffer.from(whole);
    damaged[damaged.length >> 1] ^= 1;
    for (const bad of [damaged, whole.subarray(0, whole.length - 10)]) {
      fs.writeFileSync(archive, bad);
      const { code, output } = await computer.run();
      expect(output).toContain('the download is damaged');
      expect(code).toBe(1);
      await unchanged();
    }
    fs.writeFileSync(manifest, 'version=1.1.0; rm -rf ~\narchive=x\nsize=1\nsha256=0\n');
    expect((await computer.run()).output).toContain("manifest can't be read");
    await unchanged();

    server.publish('1.2.0', { broken: true });
    const first = newComputer();
    expect((await first.run()).output).toContain('Ouijit was not installed');
    expect(fs.existsSync(first.app)).toBe(false);
    const broken = await computer.run();
    expect(broken.code).toBe(1);
    expect(broken.output).toMatch(/stand-in cannot start.*Ouijit 1\.0\.0 is still installed/s);
    await unchanged();
    computer.fake('ldd', 'echo "	libnss3.so => not found"; echo "	libc.so.6 => /lib/libc.so.6 (0x0)"');
    expect((await computer.run()).output).toMatch(/missing these libraries.*\n {2}libnss3\.so\n/);
    await unchanged();
  });

  test('asks once to add the AppArmor profile, and downloads nothing without it', async () => {
    computer.kernelSetting('kernel/apparmor_restrict_unprivileged_userns', 1);
    computer.fake('apparmor_parser', '[ -z "$PARSER_FAILS" ]');
    computer.fake('sudo', 'exec "$@"');

    const declined = await computer.run({ answers: ['n'] });
    expect(declined.code).toBe(1);
    expect(declined.output).toMatch(/Any program placed at that path is exempt.*sudo apparmor_parser -r/s);
    for (const before of [null, 'profile of-their-own {}\n']) {
      if (before) fs.writeFileSync(computer.profile, before);
      const failed = await computer.run({ answers: ['y'], env: { PARSER_FAILS: '1' } });
      expect(failed.code).toBe(1);
      expect(fs.existsSync(computer.profile) ? fs.readFileSync(computer.profile, 'utf8') : null).toBe(before);
    }
    expect((await computer.run({ answers: ['n'] })).output).toContain('replaces a different profile');
    fs.rmSync(computer.profile);
    expect(archivesAsked()).toEqual([]);
    expect(contents(computer.home)).toEqual({});

    const added = await computer.run({ answers: ['y', 'n'] });
    expect(added.output).toContain('Installed Ouijit 1.0.0');
    expect(fs.readFileSync(computer.profile, 'utf8')).toContain(
      `profile ${path.basename(computer.profile)} "${computer.app}/versions/*/ouijit" flags=(unconfined) {\n  userns,\n`,
    );
    server.publish('1.1.0');
    computer.fake('sudo', 'exit 1');
    expect((await computer.run()).output).toContain('Updated Ouijit from 1.0.0 to 1.1.0');
  });

  test('installs beside another copy only when told to, and changes nothing of it', async () => {
    const other = path.join(computer.home, '.local/share/ouijit-linux-x64');
    packagedApp(path.dirname(other), '0.9.0');
    fs.mkdirSync(path.dirname(computer.command), { recursive: true });
    fs.symlinkSync(path.join(other, 'ouijit'), computer.command);
    fs.mkdirSync(path.dirname(computer.menuEntry), { recursive: true });
    fs.writeFileSync(computer.menuEntry, '[Desktop Entry]\nName=Mine\n');
    const before = contents(computer.home);

    const declined = await computer.run({ answers: [''] });
    expect(declined.code).toBe(1);
    expect(declined.output).toContain('the same projects');
    expect(contents(computer.home)).toEqual(before);

    computer.open(path.join(other, 'ouijit'));
    const beside = await computer.run({ answers: ['y'] });
    expect(beside.output).toContain('Another copy of Ouijit is open. Quit it');
    computer.quitAll();
    expect(beside.code).toBe(0);
    expect(beside.output).toContain(`Left ${computer.command} as it is`);
    expect(beside.output).toContain(`Left ${computer.menuEntry} as it is`);
    expect(await computer.installed()).toBe('1.0.0');
    expect(contents(computer.home)).toMatchObject(before);
    const recorded = JSON.parse(fs.readFileSync(path.join(computer.app, 'install.json'), 'utf8'));
    expect(recorded.files).toEqual([expect.stringContaining('ouijit.png')]);

    // Answered already, so an update needs no terminal.
    server.publish('1.1.0');
    expect((await computer.run()).output).toContain('Updated Ouijit');
    expect((await computer.run({ args: ['--uninstall'], answers: ['y'] })).code).toBe(0);
    expect(contents(computer.home)).toMatchObject(before);
  });

  test('moves over from a package on Enter, and says how to remove it', async () => {
    const packages = { 'dpkg-query': 'echo install ok installed', pacman: '[ "$2" = ouijit-bin ]' };
    const removals = { 'dpkg-query': 'sudo apt remove ouijit', pacman: 'sudo pacman -R ouijit-bin' };
    for (const tool of ['dpkg-query', 'pacman'] as const) {
      const on = newComputer();
      on.fake(tool, packages[tool]);
      expect((await on.run({ answers: ['n'] })).output).toContain('nothing was changed');
      expect(contents(on.home)).toEqual({});
      const { code, output } = await on.run({ answers: [''] });
      expect(output).toMatch(/no longer maintained.*same projects, settings and data.*Installed Ouijit 1\.0\.0/s);
      expect(output).toContain(`\n  ${removals[tool]}\n`);
      expect(code).toBe(0);
      expect(await on.installed()).toBe('1.0.0');
      // Until it is removed, also where nothing is left to ask.
      expect((await on.run()).output).toContain(removals[tool]);
    }
  });

  test('run again, it updates beside an open app, repairs a version that no longer starts, and never goes back', async () => {
    await computer.run();
    computer.open(path.join(computer.app, 'current/ouijit'));
    server.publish('1.1.0');
    const updated = await computer.run({ answers: [] });
    expect(updated.output).toContain('Ouijit is open. Restart it to use 1.1.0');
    expect(await computer.installed()).toBe('1.1.0');
    expect(fs.existsSync(path.join(computer.app, 'versions/1.0.0/ouijit'))).toBe(true);

    // Nothing to download, so a full disk is no reason not to repair the rest.
    computer.fake('df', 'echo header; echo "disk 100 90 10 90% /"');
    server.requests.length = 0;
    fs.rmSync(computer.menuEntry);
    expect((await computer.run()).output).toContain('Ouijit 1.1.0 is installed');
    expect(archivesAsked()).toEqual([]);
    expect(fs.existsSync(computer.menuEntry)).toBe(true);

    fs.writeFileSync(path.join(computer.app, 'current/broken'), '');
    expect((await computer.run()).output).toContain('Quit it first');
    computer.quitAll();
    expect((await computer.run()).output).toContain('MB free');
    fs.rmSync(path.join(computer.bin, 'df'));
    expect((await computer.run()).code).toBe(0);
    expect(fs.existsSync(path.join(computer.app, 'current/broken'))).toBe(false);

    server.publish('1.1.0-beta.1');
    expect((await computer.run()).output).toContain('newer than the latest release');
    expect(await computer.installed()).toBe('1.1.0');
  });

  test('two at once: the second one leaves the first to it', async () => {
    await computer.run();
    server.publish('1.1.0');
    const unlock = await lock(computer.app);
    expect(unlock).not.toBeNull();
    const { code, output } = await computer.run();
    expect(output).toContain('another install or update of Ouijit is running');
    expect(code).toBe(1);
    await unlock!();
    expect((await computer.run()).code).toBe(0);
  });

  test('killed at any step, it leaves the old version or the new one, and the next run finishes', async () => {
    // Each program that changes something, ending the script instead the nth time one runs.
    const changing = ['mkdir', 'mktemp', 'mv', 'ln', 'rm', 'tar', 'cp', 'curl', 'touch', 'timeout', 'sha256sum'];
    const real = Object.fromEntries(changing.map((name) => [name, findTool(name)!]));
    const older = await serveReleases(path.join(releases, 'older'));
    older.publish('1.0.0');
    server.publish('1.1.0');

    async function finishesAt(step: number, from: string | null): Promise<boolean> {
      const on = newComputer();
      if (from) expect((await on.run({ env: { OUIJIT_INSTALL_BASE: older.url } })).code).toBe(0);
      for (const [name, file] of Object.entries(real))
        on.fake(name, `echo >>"$STEPS"; [ "$(wc -l <"$STEPS")" -ne "$KILL_AT" ] || kill -9 0; exec ${file} "$@"`);
      const env = { STEPS: path.join(on.root, 'steps'), KILL_AT: String(step) };
      const { code } = await on.run({ env });
      expect([from, '1.1.0'], `after step ${step}`).toContain(await on.installed());
      if (code !== 0) {
        const again = await on.run({ env: { ...env, KILL_AT: '0' } });
        expect(again.code, `the run after step ${step}: ${again.output}`).toBe(0);
      }
      expect(await on.installed()).toBe('1.1.0');
      expect(fs.existsSync(on.menuEntry)).toBe(true);
      expect(fs.readdirSync(on.app).sort()).toEqual(['.lock', 'current', 'install.json', 'versions']);
      on.remove();
      return code === 0;
    }

    const AT_ONCE = 12;
    for (const from of [null, '1.0.0']) {
      for (let step = 1, finished = false; !finished; step += AT_ONCE) {
        const steps = Array.from({ length: AT_ONCE }, (_, i) => finishesAt(step + i, from));
        finished = (await Promise.all(steps)).includes(true);
        expect(step).toBeLessThan(200);
      }
    }
    await older.close();
  }, 60_000);

  test('offers to put the command on PATH in bash, zsh and fish, and takes it out again', async () => {
    const shells = [
      { name: 'bash', file: '.bashrc', args: ['-ic'] },
      { name: 'zsh', file: '.zshrc', args: ['-ic'] },
      { name: 'fish', file: '.config/fish/conf.d/ouijit.fish', args: ['-c'] },
    ];
    for (const { name, file, args } of shells) {
      const shell = findTool(name);
      const on = newComputer();
      on.env.SHELL = shell ?? `/bin/${name}`;
      const startup = path.join(on.home, file);
      // With no newline at its end, as an editor may leave it.
      if (name !== 'fish') fs.writeFileSync(startup, 'export MINE=1');

      const declined = await on.run({ answers: ['n'] });
      expect(declined.output, name).toContain("add this to your shell's startup file");
      const before = contents(on.home);
      const added = await on.run({ answers: ['y'] });
      expect(added.output, name).toContain('works in new terminals');
      if (shell) {
        const env = { HOME: on.home, PATH: REAL_PATH, TERM: 'dumb' };
        const found = execFileSync(shell, [...args, 'command -v ouijit'], { env, encoding: 'utf8', stdio: 'pipe' });
        expect(found.trim(), name).toBe(on.command);
      }
      expect((await on.run({ answers: [] })).output, name).toContain('works in new terminals');
      expect(Object.keys(contents(on.home))).toEqual(expect.arrayContaining(Object.keys(before)));

      expect((await on.run({ args: ['--uninstall'], answers: ['y'] })).code, name).toBe(0);
      if (name === 'fish') expect(fs.existsSync(startup)).toBe(false);
      else expect(fs.readFileSync(startup, 'utf8')).toBe('export MINE=1\n');
    }
  });

  test('offers to start Ouijit where there is a display', async () => {
    const env = { DISPLAY: ':99', PATH: `${computer.bin}:${path.dirname(computer.command)}:${REAL_PATH}` };
    const { output } = await computer.run({ answers: ['y'], env });
    expect(output).toContain('Start Ouijit now?');
    const opened = () => usersOf(path.join(computer.app, 'versions/1.0.0'));
    await expect.poll(opened).toHaveLength(1);
    process.kill((await opened())[0], 'SIGKILL');
  });

  test('installs into a folder kept elsewhere through a symlink, and uninstalls what is there but not the symlink', async () => {
    const elsewhere = path.join(computer.root, 'big-disk');
    fs.mkdirSync(elsewhere);
    fs.mkdirSync(path.dirname(computer.app), { recursive: true });
    fs.symlinkSync(elsewhere, computer.app);
    fs.writeFileSync(path.join(elsewhere, 'theirs'), '');
    expect((await computer.run()).output).toContain('did not make it');
    fs.rmSync(path.join(elsewhere, 'theirs'));

    expect((await computer.run()).code).toBe(0);
    expect(await computer.installed()).toBe('1.0.0');
    expect((await computer.run({ args: ['--uninstall'], answers: ['y'] })).code).toBe(0);
    expect(fs.readdirSync(elsewhere)).toEqual([]);
    expect(fs.readlinkSync(computer.app)).toBe(elsewhere);
  });

  test('uninstalls nothing from an app opened while it asked, and leaves a startup file it cannot copy', async () => {
    const startup = path.join(computer.home, '.bashrc');
    fs.writeFileSync(startup, 'export MINE=1\n');
    expect((await computer.run({ answers: ['y'] })).output).toContain('works in new terminals');
    const before = fs.readFileSync(startup, 'utf8');

    const asked = await computer.run({
      args: ['--uninstall'],
      answers: ['y'],
      beforeAnswer: () => computer.open(path.join(computer.app, 'current/ouijit')),
    });
    expect(asked.output).toContain('was opened meanwhile');
    expect(await computer.installed()).toBe('1.0.0');
    computer.quitAll();

    computer.fake('grep', `[ "$1" != -vxF ] || { echo cut; exit 2; }\nexec ${findTool('grep')} "$@"`);
    const uninstalled = await computer.run({ args: ['--uninstall'], answers: ['y'] });
    expect(uninstalled.output).toContain(`Left ${startup} as it is`);
    expect(uninstalled.code).toBe(0);
    expect(fs.readFileSync(startup, 'utf8')).toBe(before);
  });

  test('uninstalls an app that no longer starts, ending its background server and terminals itself', async () => {
    await computer.run();
    computer.openHolder();
    fs.writeFileSync(path.join(computer.home, '.config/ouijit/ouijit.db'), 'projects');
    fs.writeFileSync(path.join(computer.app, 'current/broken'), '');

    const { code, output } = await computer.run({ args: ['--uninstall'], answers: ['y'] });
    expect(output).toContain('Uninstalled Ouijit');
    expect(code).toBe(0);
    expect(await usersOf(path.join(computer.home, '.config/ouijit/ouid'))).toEqual([]);
    expect(fs.existsSync(computer.app)).toBe(false);
    expect(fs.existsSync(path.join(computer.home, '.config/ouijit/ouid/install'))).toBe(false);
    expect(fs.readFileSync(path.join(computer.home, '.config/ouijit/ouijit.db'), 'utf8')).toBe('projects');
  });

  test('uninstalls all it added and none of the user’s work, once Ouijit is closed', async () => {
    const work = {
      '.config/ouijit/ouijit.db': 'projects',
      'Ouijit/worktrees/a/T-1/file': 'work',
      '.local/share/applications/other.desktop': 'theirs',
    };
    for (const [name, text] of Object.entries(work)) {
      fs.mkdirSync(path.dirname(path.join(computer.home, name)), { recursive: true });
      fs.writeFileSync(path.join(computer.home, name), text);
    }
    const before = contents(computer.home);
    const uninstall = (answers?: string[]) => computer.run({ args: ['--uninstall'], answers });
    expect((await uninstall(['y'])).output).toContain('there is no Ouijit installed by this script');
    await computer.run();
    const installed = contents(computer.home);

    const noTerminal = await uninstall();
    expect(noTerminal.code).toBe(1);
    computer.open(path.join(computer.app, 'current/ouijit'));
    const open = await uninstall([]);
    expect(open.code).toBe(1);
    expect(open.output).toContain('Quit it first');
    computer.quitAll();

    // Its background server's folder, with a terminal's holder still running from it.
    computer.openHolder();
    const declined = await uninstall(['n']);
    expect(declined.output).toMatch(/1 terminal is still running.*Uninstall Ouijit\?/s);
    computer.quitAll();
    fs.rmSync(path.join(computer.home, '.config/ouijit/ouid'), { recursive: true });
    expect(contents(computer.home)).toEqual(installed);

    fs.writeFileSync(computer.profile, '');
    const { code, output } = await uninstall(['y']);
    expect(code).toBe(0);
    expect(output).toContain(`Its data is still in ${computer.home}/.config/ouijit`);
    expect(output).toContain(`apparmor_parser -R /etc/apparmor.d/${path.basename(computer.profile)}`);
    expect(contents(computer.home)).toEqual(before);
  });
});
