import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { installLock } from '../../../updates/record';
import { usersOf } from '../../../utils/processes';
import { findTool } from '../../findTool';
import { Computer, contents, INSTALL, REAL_PATH, SCRIPT } from './computer';
import { packagedApp, serveReleases, type ReleaseServer } from './releases';

describe.skipIf(process.platform !== 'linux' || process.arch !== 'x64')('the install script', () => {
  let releases: string;
  let server: ReleaseServer;
  let computer: Computer;
  const made: Computer[] = [];

  function newComputer(home?: string): Computer {
    const one = new Computer(server.url, home);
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
    expect(fs.readFileSync(computer.icon, 'utf8')).toBe('icon');
    const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
    const { folders, ...record } = computer.recorded();
    expect(record).toEqual({
      schema: 1,
      app: 'ouijit',
      versions: ['1.0.0'],
      staging: [],
      temporary: [],
      files: [
        `${sha256(entry)}  ${computer.menuEntry}`,
        `${sha256('icon')}  ${computer.icon}`,
        `${sha256(`a link to ${computer.app}/current/ouijit\n`)}  ${computer.command}`,
      ],
      startupFiles: [],
    });
    expect(folders).toContain(path.join(computer.home, '.local'));

    const built = contents(path.join(releases, 'packaged/1.0.0/ouijit-linux-x64'));
    const { '.checked': stamp, ...unpacked } = contents(path.join(computer.app, 'versions/1.0.0'));
    expect(stamp).toBeDefined();
    expect(unpacked).toEqual(built);
    expect(fs.readdirSync(computer.app).sort()).toEqual(INSTALL);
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
        'a path its record could not be read back from',
        /character/,
        (on) => (on.env.XDG_DATA_HOME = path.join(on.root, 'da\tta')),
      ],
      [
        'its data in the folder of the app',
        /would keep its data in/,
        (on) => (on.env.XDG_CONFIG_HOME = path.join(on.home, '.local/share')),
      ],
      [
        'its data in the folder of the app, through a symlink',
        /would keep its data in/,
        (on) => {
          fs.mkdirSync(on.app, { recursive: true });
          fs.mkdirSync(path.join(on.home, '.config'));
          fs.symlinkSync(on.app, path.join(on.home, '.config/ouijit'));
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
              if (name === tool || name === 'pacman') continue;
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

    // Its file is still there, and whether it is loaded is not known, or an administrator has unloaded it.
    server.requests.length = 0;
    for (const answer of [
      'echo "aa-exec: not found" >&2; exit 127',
      `[ "$2" != ${path.basename(computer.profile)} ] || { echo "aa-exec: ERROR: profile '$2' does not exist" >&2; exit 1; }`,
    ]) {
      computer.fake('aa-exec', answer);
      const unloaded = await computer.run();
      expect(unloaded.code).toBe(1);
      expect(unloaded.output).toMatch(/not seem to be loaded.*sudo apparmor_parser -r.*no terminal/s);
    }
    expect(archivesAsked()).toEqual([]);
    computer.fake('apparmor_parser', 'touch "$HOME/loaded"');
    expect((await computer.run({ answers: ['y', 'n'] })).output).toContain('Updated Ouijit from 1.0.0 to 1.1.0');
    expect(fs.existsSync(path.join(computer.home, 'loaded'))).toBe(true);

    computer.fake('aa-exec', 'exit 0');
    computer.fake('sudo', 'exit 1');
    expect((await computer.run()).output).toContain('Ouijit 1.1.0 is installed');
  });

  test('says how to remove the AppArmor profile an earlier script shared between users, and leaves it', async () => {
    const shared = path.join(path.dirname(computer.profile), 'ouijit');
    const removal = 'sudo apparmor_parser -R /etc/apparmor.d/ouijit; sudo rm /etc/apparmor.d/ouijit';
    // Another program's, or a package's.
    fs.writeFileSync(shared, 'profile ouijit /opt/ouijit/ouijit flags=(unconfined) {}\n');
    expect((await computer.run()).output).not.toContain(removal);
    const contents = 'profile ouijit @{HOME}/.local/share/ouijit/versions/*/ouijit flags=(unconfined) {}\n';
    fs.writeFileSync(shared, contents);
    expect((await computer.run()).output).toContain(removal);
    expect((await computer.run({ args: ['--uninstall'], answers: ['y'] })).output).toContain(removal);
    expect(fs.readFileSync(shared, 'utf8')).toBe(contents);
  });

  test('gives each home under /home an AppArmor profile that covers it alone', () => {
    const functions = fs.readFileSync(SCRIPT, 'utf8').replace('\n{ main "$@"; }\n', '\n');
    const profileOf = (user: string) => {
      const root = `/home/${user}/.local/share/ouijit`;
      const script = `${functions}\nREAL_ROOT=${root}\nset_profile\nprofile\nprofile_by_hand`;
      const output = execFileSync(findTool('dash') ?? 'sh', { input: script, encoding: 'utf8' });
      const name = `ouijit-${createHash('sha256').update(root).digest('hex').slice(0, 12)}`;
      expect(output.match(/^profile .*$/m)?.[0]).toBe(
        `profile ${name} "${root}/versions/*/ouijit" flags=(unconfined) {`,
      );
      expect(output).toContain(`sudo apparmor_parser -r /etc/apparmor.d/${name}\n`);
      return name;
    };
    expect(profileOf('alice')).not.toBe(profileOf('bob'));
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
    expect(computer.recorded().files).toEqual([expect.stringContaining('ouijit.png')]);

    // Answered already, so an update needs no terminal.
    server.publish('1.1.0');
    expect((await computer.run()).output).toContain('Updated Ouijit');
    expect((await computer.run({ args: ['--uninstall'], answers: ['y'] })).code).toBe(0);
    expect(contents(computer.home)).toMatchObject(before);
  });

  test('moves over from the AUR package on Enter, and says how to remove it', async () => {
    computer.fake('pacman', '[ "$2" = ouijit-bin ]');
    expect((await computer.run({ answers: ['n'] })).output).toContain('nothing was changed');
    expect(contents(computer.home)).toEqual({});
    const { code, output } = await computer.run({ answers: [''] });
    expect(output).toMatch(
      /AUR package.*no longer maintained.*same projects, settings and data.*Installed Ouijit 1\.0\.0/s,
    );
    expect(output).toContain('\n  sudo pacman -R ouijit-bin\n');
    expect(code).toBe(0);
    expect(await computer.installed()).toBe('1.0.0');
    // Until it is removed, also where nothing is left to ask.
    expect((await computer.run()).output).toContain('sudo pacman -R ouijit-bin');
    computer.open(path.join(computer.app, 'current/ouijit'));
    expect((await computer.run()).output).toContain('sudo pacman -R ouijit-bin');
  });

  test('uninstalling leaves the background server running while there is any other copy, open or not', async () => {
    const other = packagedApp(path.join(computer.home, 'apps'), '0.9.0');
    const usedBy = path.join(other, 'resources');
    const ours = path.join(computer.app, 'current/resources');
    const elsewhere: [string, () => void, string[]][] = [
      ['open', () => computer.open(path.join(other, 'ouijit')), [ours]],
      ['used the server before this one did', () => {}, [usedBy, ours]],
      ['on PATH', () => fs.symlinkSync(path.join(other, 'ouijit'), path.join(computer.bin, 'ouijit')), [ours]],
      ['a package', () => computer.fake('pacman', '[ "$2" = ouijit-bin ]'), [ours]],
    ];
    for (const [name, arrange, users] of elsewhere) {
      expect((await computer.run({ answers: name === 'open' ? [] : undefined })).code, name).toBe(0);
      // So that the script would have to end the server itself, which the stand-in does not do.
      fs.writeFileSync(path.join(computer.app, 'current/broken'), '');
      computer.openServer('bin/ouijit-holder', users);
      computer.openServer('bin/ouijit');
      arrange();
      const { code, output } = await computer.run({ args: ['--uninstall'], answers: ['y'] });
      expect(output, name).toMatch(/background server stays.*another copy.*Uninstalled Ouijit/s);
      expect(code, name).toBe(0);
      expect(fs.existsSync(computer.app), name).toBe(false);
      await expect.poll(() => usersOf(computer.server), name).toHaveLength(2);
      // What the server goes by once this install is gone.
      if (name !== 'a package')
        expect(fs.readFileSync(path.join(computer.server, '../owner'), 'utf8').split('\n'), name).toContain(usedBy);
      computer.quitAll();
      fs.rmSync(path.join(computer.bin, 'ouijit'), { force: true });
      fs.rmSync(path.join(computer.server, '..'), { recursive: true });
    }
  });

  test('uninstalling ends no terminal that was started, and no server another copy began to use, while it asked', async () => {
    const other = packagedApp(path.join(computer.home, 'apps'), '0.9.0');
    await computer.run();
    fs.writeFileSync(path.join(computer.app, 'current/broken'), '');
    computer.openServer('node/bin/node');
    const before = contents(computer.home);
    const terminal = await computer.run({
      args: ['--uninstall'],
      answers: ['y'],
      beforeAnswer: () => computer.openServer(),
    });
    expect(terminal.output).toMatch(/started meanwhile.*Nothing was removed/);
    expect(terminal.code).toBe(1);
    expect(contents(computer.home)).toMatchObject(before);
    await expect.poll(() => usersOf(computer.server)).toHaveLength(2);

    const opened = await computer.run({
      args: ['--uninstall'],
      answers: ['y'],
      // A window that has started a terminal and been closed again.
      beforeAnswer: () => computer.openServer('bin/ouijit-holder', [path.join(other, 'resources')]),
    });
    expect(opened.output).toMatch(/server stays: another copy.*Uninstalled Ouijit/s);
    await expect.poll(() => usersOf(computer.server)).toHaveLength(3);
  });

  test('offers to end the background server once no other copy is left, wherever the home folder is', async () => {
    // Names that are also in the paths of the server, and of what an app ships.
    for (const home of ['home/ouid', 'resources/home']) {
      const on = newComputer(home);
      await on.run();
      const window = path.join(on.app, 'current/ouijit');
      on.open(window);
      expect((await on.run({ args: ['--uninstall'], answers: [] })).output, home).toContain('Quit it first');
      on.quitAll();

      fs.writeFileSync(path.join(on.app, 'current/broken'), '');
      on.openServer('bin/ouijit-holder', [
        path.join(on.home, 'gone/resources'),
        path.join(on.app, 'current/resources'),
      ]);
      const { code, output } = await on.run({ args: ['--uninstall'], answers: ['y'] });
      expect(output, home).toMatch(/1 terminal is still.*Uninstalled Ouijit/s);
      expect(code, home).toBe(0);
    }
  });

  test('an install that ran out of power while it unpacked does not count against the free space of the next', async () => {
    computer.fake('tar', 'kill -9 0');
    expect((await computer.run()).code).not.toBe(0);
    const abandoned = computer.recorded().staging[0].split('  ')[1];
    expect(fs.existsSync(path.join(computer.app, abandoned))).toBe(true);
    fs.rmSync(path.join(computer.bin, 'tar'));
    computer.fake(
      'df',
      `[ -d "$HOME/.local/share/ouijit/${abandoned}" ] && free=1 || free=9000000; echo header; echo "disk 100 90 $free 90% /"`,
    );
    const { code, output } = await computer.run();
    expect(output).toContain('Installed Ouijit 1.0.0');
    expect(code).toBe(0);
    expect(fs.existsSync(path.join(computer.app, abandoned))).toBe(false);
  });

  test('takes nothing for its own by its name: not in the folder it installs into, nor beside a file it changes', async () => {
    const elsewhere = path.join(computer.root, 'big-disk');
    fs.mkdirSync(path.join(elsewhere, '.staging-photos'), { recursive: true });
    fs.mkdirSync(path.dirname(computer.app), { recursive: true });
    fs.symlinkSync(elsewhere, computer.app);
    const theirs = contents(elsewhere);
    expect((await computer.run()).output).toContain('did not make it');
    expect(contents(elsewhere)).toEqual(theirs);
    fs.rmSync(path.join(elsewhere, '.staging-photos'), { recursive: true });
    fs.writeFileSync(path.join(elsewhere, '.lock'), 'theirs');
    expect((await computer.run()).output).toContain('did not make it');
    expect(fs.readFileSync(path.join(elsewhere, '.lock'), 'utf8')).toBe('theirs');
    fs.rmSync(path.join(elsewhere, '.lock'));

    const dotfiles = path.join(computer.root, 'dotfiles');
    fs.mkdirSync(dotfiles);
    fs.writeFileSync(path.join(dotfiles, 'bashrc'), 'export MINE=1\n');
    const startup = path.join(computer.home, '.bashrc');
    fs.symlinkSync(path.join(dotfiles, 'bashrc'), startup);
    for (const file of [startup, path.join(dotfiles, 'bashrc')]) fs.writeFileSync(`${file}.ouijit-backup`, 'theirs');
    const before = contents(computer.root);
    expect((await computer.run({ answers: ['y'] })).code).toBe(0);
    for (const dir of ['.staging-photos', 'versions/0.1.0']) fs.mkdirSync(path.join(computer.app, dir));
    expect((await computer.run()).code).toBe(0);
    const { output } = await computer.run({ args: ['--uninstall'], answers: ['y'] });
    expect(output).toContain(`Left ${computer.app}, which has files`);
    expect(fs.readdirSync(elsewhere).sort()).toEqual(['.staging-photos', 'versions']);
    expect(fs.readdirSync(path.join(elsewhere, 'versions'))).toEqual(['0.1.0']);
    fs.rmSync(path.join(elsewhere, '.staging-photos'), { recursive: true });
    fs.rmSync(path.join(elsewhere, 'versions'), { recursive: true });
    expect(contents(computer.root)).toEqual(before);
  });

  test('leaves a menu entry the user has changed, and an icon like its own that was there before it', async () => {
    fs.mkdirSync(path.dirname(computer.icon), { recursive: true });
    fs.writeFileSync(computer.icon, 'icon');
    for (let run = 0; run < 2; run++) expect((await computer.run()).output).toContain(`Left ${computer.icon} as it is`);
    fs.appendFileSync(computer.menuEntry, 'NoDisplay=true\n');
    const changed = fs.readFileSync(computer.menuEntry, 'utf8');
    expect((await computer.run()).output).toContain(`Left ${computer.menuEntry} as it is`);
    const { output } = await computer.run({ args: ['--uninstall'], answers: ['y'] });
    expect(output).toContain(`Left ${computer.menuEntry} as it is`);
    expect(fs.readFileSync(computer.menuEntry, 'utf8')).toBe(changed);
    expect(fs.readFileSync(computer.icon, 'utf8')).toBe('icon');
  });

  test('remembers what it added under another XDG_DATA_HOME, and leaves what the user has put in its place', async () => {
    const elsewhere = path.join(computer.root, 'data');
    await computer.run({ env: { XDG_DATA_HOME: elsewhere } });
    await computer.run();
    const menuEntry = path.join(elsewhere, 'applications/ouijit.desktop');
    for (const file of [menuEntry, computer.menuEntry]) expect(fs.existsSync(file)).toBe(true);

    fs.writeFileSync(computer.menuEntry, '[Desktop Entry]\nName=Mine\n');
    const icon = computer.icon;
    fs.writeFileSync(icon, 'mine');
    expect((await computer.run()).output).toContain(`Left ${computer.menuEntry} as it is`);
    expect((await computer.run({ args: ['--uninstall'], answers: ['y'] })).code).toBe(0);
    expect(fs.existsSync(elsewhere)).toBe(false);
    expect(fs.readFileSync(computer.menuEntry, 'utf8')).toContain('Name=Mine');
    expect(fs.readFileSync(icon, 'utf8')).toBe('mine');

    // Replaced since the last run, with nothing having looked at them again.
    const on = newComputer();
    on.env.SHELL = '/bin/fish';
    await on.run({ answers: ['y'] });
    const fish = path.join(on.home, '.config/fish/conf.d/ouijit.fish');
    for (const file of [on.menuEntry, fish]) fs.writeFileSync(file, 'mine\n');
    expect((await on.run({ args: ['--uninstall'], answers: ['y'] })).output).toContain(`Left ${on.menuEntry} as it is`);
    for (const file of [on.menuEntry, fish]) expect(fs.readFileSync(file, 'utf8')).toBe('mine\n');
  });

  test('run again, it updates beside an open app, repairs a version that no longer starts, and never goes back', async () => {
    await computer.run();
    computer.open(path.join(computer.app, 'current/ouijit'));
    server.publish('1.1.0');
    const updated = await computer.run({ answers: [] });
    expect(updated.output).toMatch(/Ouijit is open.*open it again to use 1\.1\.0/);
    expect(await computer.installed()).toBe('1.1.0');
    expect(fs.existsSync(path.join(computer.app, 'versions/1.0.0/ouijit'))).toBe(true);

    // Nothing to download, so a full disk is no reason not to repair the rest.
    computer.fake('df', 'echo header; echo "disk 100 90 10 90% /"');
    server.requests.length = 0;
    fs.rmSync(computer.menuEntry);
    expect((await computer.run()).output).toContain('Ouijit 1.1.0 is installed');
    expect(archivesAsked()).toEqual([]);
    expect(fs.existsSync(computer.menuEntry)).toBe(true);

    // Neither a missing stamp nor a full disk is a reason to delete the version that is in use.
    const running = path.join(computer.app, 'versions/1.1.0');
    computer.open(path.join(running, 'ouijit'));
    fs.rmSync(path.join(running, '.checked'));
    fs.writeFileSync(path.join(running, 'broken'), '');
    expect((await computer.run()).output).toContain('MB free');
    expect(fs.realpathSync(path.join(computer.app, 'current/ouijit'))).toBe(path.join(running, 'ouijit'));
    fs.rmSync(path.join(running, 'broken'));
    expect((await computer.run()).output).toContain('Ouijit 1.1.0 is installed');
    expect(await computer.installed()).toBe('1.1.0');

    fs.writeFileSync(path.join(running, 'broken'), '');
    fs.rmSync(path.join(computer.bin, 'df'));
    expect((await computer.run()).code).toBe(0);
    expect(fs.existsSync(path.join(computer.app, 'current/broken'))).toBe(false);
    expect(fs.existsSync(path.join(running, 'ouijit'))).toBe(true);
    computer.quitAll();
    await expect.poll(() => usersOf(running)).toEqual([]);
    await computer.run();
    expect(computer.recorded().versions).toEqual(['1.0.0', '1.1.0+2']);
    expect(fs.existsSync(running)).toBe(false);

    server.publish('1.1.0-beta.1');
    expect((await computer.run()).output).toContain('newer than the latest release');
    expect(await computer.installed()).toBe('1.1.0');
  });

  test('changes nothing over a record that is damaged, out of place or from an earlier script, or a folder replaced by a link', async () => {
    await computer.run();
    const precious = path.join(computer.home, 'precious');
    fs.mkdirSync(path.join(precious, '1.0.0'), { recursive: true });
    fs.writeFileSync(path.join(precious, '1.0.0/work'), 'work');
    fs.writeFileSync(path.join(precious, 'notes'), 'notes');
    const file = path.join(computer.app, 'install.json');
    const whole = fs.readFileSync(file, 'utf8');
    const record = computer.recorded();
    const changed = (lists: object) => `${JSON.stringify({ ...record, ...lists }, null, 2)}\n`;
    const { versions: _, ...unlisted } = record;
    const write = (text: string) => () => fs.writeFileSync(file, text);
    const link = (name: string, to: string) => () => {
      fs.rmSync(path.join(computer.app, name), { recursive: true, force: true });
      fs.symlinkSync(to, path.join(computer.app, name));
    };
    const notes = path.join(precious, 'notes');
    const cases: [name: string, spoil: () => void, says: RegExp][] = [
      ['a temporary file that is not one', write(changed({ temporary: [notes] })), /damaged/],
      ['staging that is versions/', write(changed({ staging: [`${'a'.repeat(32)}  versions`] })), /damaged/],
      ['staging that is elsewhere', write(changed({ staging: [`${'a'.repeat(32)}  ../../../precious`] })), /damaged/],
      ['a version that is elsewhere', write(changed({ versions: ['1.0.0', '../../../../precious'] })), /damaged/],
      ['a file from elsewhere', write(changed({ files: [`${'a'.repeat(64)}  ${notes}`] })), /damaged/],
      ['another list', write(changed({ more: [] })), /damaged/],
      ['a cut-off end', write(whole.slice(0, -20)), /damaged/],
      ['a broken entry', write(whole.replace('"1.0.0"', '"1.0.0')), /damaged/],
      [
        'an earlier script’s',
        write(changed({}).replace(/ {2}"versions": [^\]]*\],\n/, '')),
        /earlier version of this script/,
      ],
      [
        'an earlier script’s, by its lists',
        write(`${JSON.stringify({ ...unlisted, files: [notes] }, null, 2)}\n`),
        /earlier/,
      ],
      ['versions/ elsewhere', link('versions', precious), /versions has been replaced/],
      [
        'a version elsewhere',
        link('versions/1.0.0', path.join(precious, '1.0.0')),
        /versions\/1\.0\.0 has been replaced/,
      ],
      ['a link to be written through', link('install.json.new', notes), /install\.json\.new has been replaced/],
      ['a link to be locked', link('.starting', notes), /\.starting has been replaced/],
    ];
    server.publish('1.1.0');
    const kept = contents(precious);
    const saved = path.join(computer.root, 'saved');
    fs.cpSync(computer.app, saved, { recursive: true, verbatimSymlinks: true });
    for (const [name, spoil, says] of cases) {
      spoil();
      const before = contents(computer.home);
      for (const run of [{}, { args: ['--uninstall'], answers: [] }]) {
        const { code, output } = await computer.run(run);
        expect(output, name).toMatch(says);
        expect(output, name).toContain('Nothing was changed');
        expect(code, name).toBe(1);
      }
      expect(contents(computer.home), name).toEqual(before);
      expect(contents(precious), name).toEqual(kept);
      fs.rmSync(computer.app, { recursive: true });
      fs.cpSync(saved, computer.app, { recursive: true, verbatimSymlinks: true });
    }
    expect((await computer.run()).code).toBe(0);
    expect(await computer.installed()).toBe('1.1.0');
  });

  test('leaves what a whole record lists but cannot show to be the script’s', async () => {
    await computer.run();
    const named = (file: string) => `${file}.ouijit-a1B2c3`;
    const [notes, beside, ours] = [path.join(computer.home, 'notes'), computer.menuEntry, computer.icon].map(named);
    const empty = path.join(computer.home, 'empty');
    fs.mkdirSync(empty);
    fs.writeFileSync(notes, '');
    fs.writeFileSync(beside, 'theirs');
    fs.copyFileSync(computer.icon, ours);
    const record = computer.recorded();
    record.temporary.push(notes, beside, ours);
    record.folders.push(empty);
    fs.writeFileSync(path.join(computer.app, 'install.json'), `${JSON.stringify(record, null, 2)}\n`);

    const { code, output } = await computer.run();
    expect(code).toBe(0);
    for (const file of [notes, beside]) expect(output).toContain(`Left ${file} as it is`);
    expect(computer.recorded().temporary).toEqual([]);
    expect((await computer.run({ args: ['--uninstall'], answers: ['y'] })).code).toBe(0);
    expect(fs.readFileSync(beside, 'utf8')).toBe('theirs');
    expect([notes, ours, empty].map((file) => fs.existsSync(file))).toEqual([true, false, true]);
  });

  test('deletes a staging folder only with its marker in it, whatever the record says', async () => {
    computer.fake('tar', 'kill -9 0');
    await computer.run();
    fs.rmSync(path.join(computer.bin, 'tar'));
    const [entry] = computer.recorded().staging;
    const [marker, name] = entry.split('  ');
    const staging = path.join(computer.app, name);
    const reused = { 'no marker': null, 'another marker': 'b'.repeat(32), 'a linked marker': 'link' };
    const file = path.join(computer.app, 'install.json');
    const stale = fs.readFileSync(file, 'utf8');
    for (const [what, inside] of Object.entries(reused)) {
      fs.rmSync(staging, { recursive: true, force: true });
      fs.mkdirSync(staging);
      fs.writeFileSync(path.join(staging, 'photos'), 'theirs');
      if (inside === 'link') {
        fs.writeFileSync(path.join(computer.home, 'marker'), marker);
        fs.symlinkSync(path.join(computer.home, 'marker'), path.join(staging, '.marker'));
      } else if (inside) fs.writeFileSync(path.join(staging, '.marker'), inside);
      fs.writeFileSync(file, stale);
      const { code, output } = await computer.run();
      expect(output, what).toContain(`Left ${staging} as it is`);
      expect(code, what).toBe(0);
      expect(fs.readFileSync(path.join(staging, 'photos'), 'utf8'), what).toBe('theirs');
    }
  });

  test('leaves an install.json.new it cannot tell is its own, and takes up a first record that was not put in place', async () => {
    computer.fake('mv', 'kill -9 0');
    await computer.run();
    fs.rmSync(path.join(computer.bin, 'mv'));
    expect(fs.readdirSync(computer.app)).toEqual(['install.json.new']);
    const scratch = path.join(computer.app, 'install.json.new');
    const first = fs.readFileSync(scratch, 'utf8');
    const saved = first.replace('"versions": [', '"versions": [\n    "0.9.0"');
    const refuses = async (runs: { args?: string[]; answers?: string[] }[]) => {
      for (const theirs of [
        '',
        '{',
        saved,
        `${first}\n`,
        first.trimEnd(),
        first.replaceAll(computer.home, '/home/other'),
      ]) {
        fs.writeFileSync(scratch, theirs);
        const before = contents(computer.home);
        for (const run of runs) {
          const { code, output } = await computer.run(run);
          expect(output, theirs).toContain(`${scratch} is in the way`);
          expect(code, theirs).toBe(1);
          expect(contents(computer.home), theirs).toEqual(before);
        }
      }
      fs.rmSync(scratch);
    };
    await refuses([{}]);
    fs.writeFileSync(scratch, first);
    expect((await computer.run()).code).toBe(0);
    expect(computer.recorded().folders).toContain(path.join(computer.home, '.local'));
    await refuses([{}, { args: ['--uninstall'], answers: [] }]);
    expect((await computer.run({ args: ['--uninstall'], answers: ['y'] })).code).toBe(0);
    expect(contents(computer.home)).toEqual({});
  });

  test('leaves an install.json.new it cannot read or hash, even with nothing in the lock to compare with', async () => {
    await computer.run();
    const scratch = path.join(computer.app, 'install.json.new');
    const lock = path.join(computer.app, '.lock');
    const sha256sum = findTool('sha256sum');
    const failing = `case $(readlink /proc/self/fd/0) in *.new) exit STATUS ;; esac\nexec ${sha256sum} "$@"`;
    const cases: [name: string, mode: number, hash?: string][] = [
      ['unreadable', 0],
      ['a hash that fails', 0o600, failing.replace('STATUS', '1')],
      ['a hash that is empty', 0o600, failing.replace('STATUS', '0')],
    ];
    for (const [name, mode, hash] of cases) {
      fs.writeFileSync(scratch, 'theirs', { mode: 0o600 });
      fs.chmodSync(scratch, mode);
      if (hash) computer.fake('sha256sum', hash);
      for (const run of [{}, { args: ['--uninstall'], answers: [] }]) {
        fs.writeFileSync(lock, '');
        const { code, output } = await computer.run(run);
        expect(output, name).toContain(`${scratch} is in the way`);
        expect(code, name).toBe(1);
      }
      fs.chmodSync(scratch, 0o600);
      expect(fs.readFileSync(scratch, 'utf8'), name).toBe('theirs');
      fs.rmSync(scratch);
    }
  });

  test('a first record is whole or not there, and one that was cut off does not stop the next install', async () => {
    const sed = findTool('sed')!;
    for (let step = 1, finished = false; !finished; step++) {
      expect(step).toBeLessThan(200);
      const on = newComputer();
      on.fake('sed', `echo >>"$STEPS"; [ "$(wc -l <"$STEPS")" -ne ${step} ] || kill -9 0; exec ${sed} "$@"`);
      await on.run({ env: { STEPS: path.join(on.root, 'steps') } });
      const record = path.join(on.app, 'install.json');
      finished = fs.existsSync(record);
      if (finished) expect(() => JSON.parse(fs.readFileSync(record, 'utf8')), `step ${step}`).not.toThrow();
      fs.rmSync(path.join(on.bin, 'sed'));
      if (fs.existsSync(on.app)) {
        const { code, output } = await on.run();
        expect(code, `after step ${step}: ${output}`).toBe(0);
        expect(fs.readdirSync(on.app).sort()).toEqual(INSTALL);
      }
      on.remove();
    }
  });

  test('does not go back from a newer version that a window has switched to since it looked', async () => {
    await computer.run();
    server.publish('1.2.0');
    await computer.run();
    const current = path.join(computer.app, 'current');
    fs.rmSync(current);
    fs.symlinkSync('versions/1.0.0', current);
    server.publish('1.1.0');
    // The lock windows decide under, which one has just let go of.
    computer.fake(
      'flock',
      `[ "$3" != 8 ] || ln -sfn versions/1.2.0 "$HOME/.local/share/ouijit/current"\nexec ${findTool('flock')} "$@"`,
    );
    const { code, output } = await computer.run();
    expect(output).toContain('Updated Ouijit from 1.0.0 to 1.2.0');
    expect(code).toBe(0);
    expect(await computer.installed()).toBe('1.2.0');
  });

  test('two at once: the second one leaves the first to it', async () => {
    await computer.run();
    server.publish('1.1.0');
    const lock = installLock(computer.app);
    expect(lock.take('alone')).toBe(true);
    const { code, output } = await computer.run();
    expect(output).toContain('another install or update of Ouijit is running');
    expect(code).toBe(1);
    lock.release();
    expect((await computer.run()).code).toBe(0);
  });

  test.each([
    ['a first install', null],
    ['an update', '1.0.0'],
    ['a repair', '1.1.0'],
  ])(
    '%s killed at any step leaves the old version or the new one, and the next run finishes',
    async (_, from) => {
      // Each program that changes something, ending the script instead the nth time one runs.
      const changing = ['mkdir', 'mktemp', 'mv', 'ln', 'rm', 'tar', 'cp', 'curl', 'touch', 'timeout', 'sha256sum'];
      const real = Object.fromEntries(changing.map((name) => [name, findTool(name)!]));
      const older = await serveReleases(path.join(releases, 'older'));
      older.publish('1.0.0');
      server.publish('1.1.0');

      async function finishesAt(step: number): Promise<boolean> {
        const on = newComputer();
        const first = from === '1.1.0' ? server : older;
        if (from) expect((await on.run({ env: { OUIJIT_INSTALL_BASE: first.url } })).code).toBe(0);
        // The version it is on already, which has to be replaced.
        if (from === '1.1.0') fs.writeFileSync(path.join(on.app, 'current/broken'), '');
        for (const [name, file] of Object.entries(real))
          on.fake(
            name,
            `[ "$KILL_AT" = 0 ] || { echo >>"$STEPS"; [ "$(wc -l <"$STEPS")" -ne "$KILL_AT" ] || kill -9 0; }; exec ${file} "$@"`,
          );
        const env = { STEPS: path.join(on.root, 'steps'), KILL_AT: String(step) };
        const { code } = await on.run({ env });
        expect([from, '1.1.0'], `after step ${step}`).toContain(await on.installed());
        if (code !== 0) {
          const again = await on.run({ env: { ...env, KILL_AT: '0' } });
          expect(again.code, `the run after step ${step}: ${again.output}`).toBe(0);
        }
        expect(await on.installed()).toBe('1.1.0');
        expect(fs.existsSync(on.menuEntry)).toBe(true);
        expect(fs.readdirSync(on.app).sort()).toEqual(INSTALL);
        expect(fs.existsSync(path.join(on.app, 'current/broken'))).toBe(false);
        expect(on.recorded()).toMatchObject({ staging: [], temporary: [] });
        expect(fs.readdirSync(path.join(on.app, 'versions')).sort()).toEqual(on.recorded().versions.sort());
        on.remove();
        return code === 0;
      }

      const AT_ONCE = 12;
      for (let step = 1, finished = false; !finished; step += AT_ONCE) {
        finished = (await Promise.all(Array.from({ length: AT_ONCE }, (_, i) => finishesAt(step + i)))).includes(true);
        expect(step).toBeLessThan(200);
      }
      await older.close();
    },
    120_000,
  );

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

    // A file it made itself, which the user has added to since.
    expect((await computer.run({ answers: ['y'] })).code).toBe(0);
    const startup = path.join(computer.home, '.bashrc');
    fs.appendFileSync(startup, 'export MINE=1\n');
    expect((await computer.run({ args: ['--uninstall'], answers: ['y'] })).output).not.toContain('Left');
    expect(contents(computer.home)).toEqual({ '.bashrc': expect.anything() });
    expect(fs.readFileSync(startup, 'utf8')).toBe('export MINE=1\n');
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

    for (const theirs of [[], ['theirs']]) {
      expect((await computer.run()).code).toBe(0);
      expect(await computer.installed()).toBe('1.0.0');
      for (const name of theirs) fs.writeFileSync(path.join(elsewhere, name), '');
      expect((await computer.run({ args: ['--uninstall'], answers: ['y'] })).code).toBe(0);
      expect(fs.readdirSync(elsewhere)).toEqual(theirs);
      expect(fs.readlinkSync(computer.app)).toBe(elsewhere);
    }
  });

  test('uninstalls none of the data an app started with another XDG_CONFIG_HOME has kept in its folder', async () => {
    await computer.run();
    const database = path.join(computer.app, 'ouijit.db');
    fs.writeFileSync(database, 'projects');
    const env = { XDG_CONFIG_HOME: path.dirname(computer.app) };
    const { code, output } = await computer.run({ args: ['--uninstall'], answers: ['y'], env });
    expect(code).toBe(0);
    expect(output).toContain(`Left ${computer.app}`);
    expect(fs.readdirSync(computer.app)).toEqual(['ouijit.db']);
    expect(fs.readFileSync(database, 'utf8')).toBe('projects');
  });

  test('killed at any step of an uninstall, it leaves startup files whole, and the next run finishes', async () => {
    const changing = ['mkdir', 'mktemp', 'mv', 'rm', 'rmdir', 'cp', 'cat', 'grep', 'timeout'];
    const real = Object.fromEntries(changing.map((name) => [name, findTool(name)!]));
    const mine = 'export MINE=1\n';

    async function finishesAt(step: number): Promise<boolean> {
      const on = newComputer();
      const dotfiles = path.join(on.root, 'dotfiles');
      fs.writeFileSync(dotfiles, mine, { mode: 0o640 });
      fs.symlinkSync(dotfiles, path.join(on.home, '.bashrc'));
      expect((await on.run({ answers: ['y'] })).output).toContain('works in new terminals');
      const added = fs.readFileSync(dotfiles, 'utf8');
      expect(added).not.toBe(mine);

      for (const [name, file] of Object.entries(real))
        on.fake(
          name,
          `[ "$KILL_AT" = 0 ] || { echo >>"$STEPS"; [ "$(wc -l <"$STEPS")" -ne "$KILL_AT" ] || kill -9 0; }; exec ${file} "$@"`,
        );
      const env = { STEPS: path.join(on.root, 'steps'), KILL_AT: String(step) };
      const args = ['--uninstall'];
      const { code } = await on.run({ args, answers: ['y'], env });
      expect([mine, added], `after step ${step}`).toContain(fs.readFileSync(dotfiles, 'utf8'));
      const again = await on.run({ args, answers: ['y'], env: { ...env, KILL_AT: '0' } });
      expect(again.output, `the run after step ${step}`).toMatch(/Uninstalled Ouijit|no Ouijit installed/);
      expect(fs.readFileSync(dotfiles, 'utf8')).toBe(mine);
      expect(fs.statSync(dotfiles).mode & 0o777).toBe(0o640);
      expect(fs.readdirSync(on.root).filter((name) => name.startsWith('dotfiles'))).toEqual(['dotfiles']);
      expect(fs.lstatSync(path.join(on.home, '.bashrc')).isSymbolicLink()).toBe(true);
      on.remove();
      return code === 0;
    }

    const AT_ONCE = 12;
    for (let step = 1, finished = false; !finished; step += AT_ONCE) {
      finished = (await Promise.all(Array.from({ length: AT_ONCE }, (_, i) => finishesAt(step + i)))).includes(true);
      expect(step).toBeLessThan(200);
    }
  }, 60_000);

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

    computer.fake('grep', `[ "$1 $2" != "-vxF -e" ] || { echo cut; exit 2; }\nexec ${findTool('grep')} "$@"`);
    const uninstalled = await computer.run({ args: ['--uninstall'], answers: ['y'] });
    expect(uninstalled.output).toContain(`Left ${startup} as it is`);
    expect(uninstalled.code).toBe(0);
    expect(fs.readFileSync(startup, 'utf8')).toBe(before);
  });

  test('uninstalls an app that no longer starts, but not a background server it could not ask about', async () => {
    for (const [program, says] of [
      ['node/bin/node', /Uninstalled Ouijit.*background server was left running/s],
      ['bin/ouijit-holder', /Uninstalled Ouijit.*Terminals are still running/s],
      [null, /Uninstalled Ouijit.*Left the background server's own files/s],
    ] as const) {
      const on = newComputer();
      await on.run();
      if (program) on.openServer(program);
      else fs.mkdirSync(path.join(on.server, '1.0.0'), { recursive: true });
      const database = path.join(on.home, '.config/ouijit/ouijit.db');
      fs.writeFileSync(database, 'projects');
      fs.writeFileSync(path.join(on.app, 'current/broken'), '');

      const { code, output } = await on.run({ args: ['--uninstall'], answers: ['y'] });
      expect(output).toMatch(says);
      expect(code).toBe(0);
      expect(await usersOf(on.server)).toHaveLength(program ? 1 : 0);
      expect(fs.existsSync(path.join(on.server, '1.0.0'))).toBe(true);
      expect(fs.existsSync(on.app)).toBe(false);
      expect(fs.readFileSync(database, 'utf8')).toBe('projects');
    }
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
    computer.openServer();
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
