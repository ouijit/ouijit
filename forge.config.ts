import type { ForgeConfig } from '@electron-forge/shared-types';
import { MakerSquirrel } from '@electron-forge/maker-squirrel';
import { MakerZIP } from '@electron-forge/maker-zip';
import { MakerDeb } from '@electron-forge/maker-deb';
import { MakerDMG } from '@electron-forge/maker-dmg';
import { VitePlugin } from '@electron-forge/plugin-vite';
import { FusesPlugin } from '@electron-forge/plugin-fuses';
import { FuseV1Options, FuseVersion } from '@electron/fuses';
import { PublisherGitHub } from '@electron-forge/publisher-github';
import path from 'path';
import { execFileSync } from 'child_process';
import fs from 'fs';
import { resolveSigningIdentity, notarizeAllowingUnstapled, notarizeDMGs } from './forge.dmg';
import { OUID_LABEL, OUID_SWITCHES, ouidHelperProgram, ouidPlist, plistDocument } from './src/ouid/launch';
import { buildHolder } from './scripts/build-holder.mjs';

const dmgSigningIdentity = resolveSigningIdentity();

// A build with its own bundle id, name and launch agent label, keeping its data
// under this path, to test the background item beside an installed Ouijit.
const testHome = process.env.OUIJIT_TEST_BUILD_HOME;
const appName = testHome ? 'ouijit-test' : 'ouijit';
const appBundleId = testHome ? 'com.electron.ouijit.test' : 'com.electron.ouijit';
const ouidLabel = testHome ? `${OUID_LABEL}.test` : OUID_LABEL;

// Copy a directory tree. Does NOT preserve unix permissions (fs.copyFileSync doesn't),
// so anything that needs +x must be chmod'd explicitly after copying.
const copyRecursive = (src: string, dest: string) => {
  if (!fs.existsSync(src)) throw new Error(`Missing ${src}`);
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyRecursive(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
};

const config: ForgeConfig = {
  packagerConfig: {
    name: appName,
    appBundleId,
    // Disabled ASAR because native modules don't load reliably from archives.
    // Node's native module loader expects .node files on the real filesystem.
    asar: false,
    icon: './src/assets/icons/icon',
    extendInfo: {
      NSMicrophoneUsageDescription: 'Allows programs run in Ouijit terminals to use the microphone.',
      NSCameraUsageDescription: 'Allows programs run in Ouijit terminals to use the camera.',
    },
    osxSign: process.env.SKIP_SIGN
      ? undefined
      : {
          optionsForFile: () => ({
            entitlements: './entitlements.mac.plist',
          }),
        },
    // ── Native module packaging ──────────────────────────────────────────
    //
    // Why this is needed:
    //   electron-forge's VitePlugin strips node_modules from the package
    //   (since Vite bundles JS). Native modules marked as rolldown externals
    //   still need their real files on disk. This hook copies them in.
    //
    // For cross-builds (e.g. Linux from macOS), set OUIJIT_CROSS_STAGING
    // to a directory with pre-built binaries for the target platform.
    afterCopy: [
      ({ buildPath, platform, arch }) => {
        const staging = process.env.OUIJIT_CROSS_STAGING;
        const nodeModulesDest = path.join(buildPath, 'node_modules');

        // 1. Copy all native modules
        const modulesToCopy = ['koffi', `@koromix/koffi-${platform}-${arch}`, 'better-sqlite3'];
        for (const mod of modulesToCopy) {
          const stagedSrc = staging ? path.join(staging, 'node_modules', mod) : null;
          const src = stagedSrc && fs.existsSync(stagedSrc)
            ? stagedSrc
            : path.join(__dirname, 'node_modules', mod);
          const dest = path.join(nodeModulesDest, mod);
          console.log(`Copying ${mod} from ${src}`);
          copyRecursive(src, dest);
        }

        // better-sqlite3 loads only prebuilds/<platform>-<arch>.node here; the
        // Mac and Linux ones go to machines reached over SSH, and the rest is
        // SQLite's sources and Windows.
        const sqliteDest = path.join(nodeModulesDest, 'better-sqlite3');
        for (const dir of ['deps', 'src', 'build', 'node_modules']) {
          fs.rmSync(path.join(sqliteDest, dir), { recursive: true, force: true });
        }
        for (const prebuild of fs.readdirSync(path.join(sqliteDest, 'prebuilds'))) {
          if (prebuild.startsWith('win32-')) fs.rmSync(path.join(sqliteDest, 'prebuilds', prebuild));
        }

        // 3. Copy nono binary (vendored by download-nono.sh / build-linux.sh).
        // The existsSync guard keeps a build working if the download step was
        // skipped — the backend then resolves nono from PATH.
        const stagedNono = staging ? path.join(staging, 'bin', 'nono') : null;
        const nonoSrc = stagedNono && fs.existsSync(stagedNono)
          ? stagedNono
          : path.join(__dirname, 'resources', 'bin', 'nono');
        if (fs.existsSync(nonoSrc)) {
          const binDest = path.join(buildPath, '..', 'bin');
          fs.mkdirSync(binDest, { recursive: true });
          fs.copyFileSync(nonoSrc, path.join(binDest, 'nono'));
          fs.chmodSync(path.join(binDest, 'nono'), 0o755);
          console.log(`Copied nono from ${nonoSrc}`);
        }

        // 3b. The terminal holder: staged for a cross build, else compiled for the target.
        // OUIJIT_REMOTE_HOLDERS holds ones built for other systems, as
        // <os>-<arch>/ouijit-holder, for machines reached over SSH.
        {
          const binDest = path.join(buildPath, '..', 'bin');
          fs.mkdirSync(binDest, { recursive: true });
          const holderDest = path.join(binDest, 'ouijit-holder');
          const stagedHolder = staging ? path.join(staging, 'bin', 'ouijit-holder') : null;
          if (stagedHolder && fs.existsSync(stagedHolder)) fs.copyFileSync(stagedHolder, holderDest);
          else if (platform === process.platform) buildHolder(holderDest, { force: true });
          else throw new Error(`No ouijit-holder staged for ${platform}-${arch}`);
          fs.chmodSync(holderDest, 0o755);
          const remoteHolders = process.env.OUIJIT_REMOTE_HOLDERS;
          if (remoteHolders) fs.cpSync(remoteHolders, path.join(binDest, 'remote'), { recursive: true });
        }

        // 3b'. ouid for plain Node, what another machine runs.
        execFileSync(process.execPath, [path.join(__dirname, 'scripts', 'build-ouid.mjs')], {
          cwd: __dirname,
          stdio: 'inherit',
        });
        fs.mkdirSync(path.join(buildPath, 'ouid'), { recursive: true });
        for (const file of ['ouid.cjs', 'holder.c']) {
          fs.copyFileSync(path.join(__dirname, 'dist-ouid', file), path.join(buildPath, 'ouid', file));
        }

        // 3c. ouid's own background-only bundle, and its launch agent, registered through SMAppService.
        if (platform === 'darwin') {
          const contents = path.join(buildPath, '..', '..');
          const program = ouidHelperProgram(appName);
          const helperBinary = path.join(contents, '..', program);
          fs.mkdirSync(path.dirname(helperBinary), { recursive: true });
          fs.copyFileSync(path.join(contents, 'MacOS', 'Electron'), helperBinary);
          fs.chmodSync(helperBinary, 0o755);
          // Its Electron Framework is the app's, three folders up rather than one; the shorter path fits in place.
          execFileSync('install_name_tool', [
            '-rpath',
            '@executable_path/../Frameworks',
            '@executable_path/../../..',
            helperBinary,
          ]);
          const version = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8')).version;
          const electronInfo = fs.readFileSync(path.join(contents, 'Info.plist'), 'utf8');
          const minimumSystem = /<key>LSMinimumSystemVersion<\/key>\s*<string>([^<]+)<\/string>/.exec(
            electronInfo,
          )?.[1];
          fs.writeFileSync(
            path.join(path.dirname(path.dirname(helperBinary)), 'Info.plist'),
            plistDocument({
              CFBundleIdentifier: `${appBundleId}.ouid`,
              CFBundleExecutable: path.basename(helperBinary),
              CFBundleName: appName,
              CFBundleDisplayName: 'Ouijit',
              CFBundlePackageType: 'APPL',
              CFBundleVersion: version,
              CFBundleShortVersionString: version,
              LSBackgroundOnly: true,
              ...(minimumSystem && { LSMinimumSystemVersion: minimumSystem }),
              NSMicrophoneUsageDescription: 'Allows programs run in Ouijit terminals to use the microphone.',
              NSCameraUsageDescription: 'Allows programs run in Ouijit terminals to use the camera.',
            }),
          );
          // An arm64 binary changed after it was signed does not run; signing the app signs this again for real.
          execFileSync('codesign', ['--force', '--sign', '-', path.resolve(helperBinary, '..', '..', '..')]);

          const agents = path.join(contents, 'Library', 'LaunchAgents');
          fs.mkdirSync(agents, { recursive: true });
          fs.writeFileSync(
            path.join(agents, `${ouidLabel}.plist`),
            ouidPlist({
              Label: ouidLabel,
              BundleProgram: program,
              ProgramArguments: [program, ...OUID_SWITCHES, ...(testHome ? [`--user-data=${testHome}/data`] : [])],
              AssociatedBundleIdentifiers: [appBundleId],
              RunAtLoad: true,
              ...(testHome && { EnvironmentVariables: { HOME: testHome } }),
            }),
          );
        }
        if (testHome) {
          const manifest = path.join(buildPath, 'package.json');
          const pkg = JSON.parse(fs.readFileSync(manifest, 'utf8'));
          fs.writeFileSync(manifest, JSON.stringify({ ...pkg, name: appName, productName: appName }, null, 2));
        }

        // 4. Copy vendored nono agent packs and their lockfile
        // (platform-independent JSON the union profile inherits) so the
        // first sandboxed launch needs no network. Same staged-else-resources
        // resolution as the binaries.
        // Uses fs.cpSync, not copyRecursive, to preserve the pack hook
        // scripts' exec bits.
        const stagedNonoShare = staging ? path.join(staging, 'share', 'nono') : null;
        const nonoShareSrc = stagedNonoShare && fs.existsSync(stagedNonoShare)
          ? stagedNonoShare
          : path.join(__dirname, 'resources', 'share', 'nono');
        if (fs.existsSync(nonoShareSrc)) {
          const nonoShareDest = path.join(buildPath, '..', 'share', 'nono');
          fs.cpSync(nonoShareSrc, nonoShareDest, { recursive: true });
          console.log(`Copied nono agent packs from ${nonoShareSrc}`);
        }

        // 5. Copy app icon for Linux
        if (platform === 'linux') {
          const iconSrc = path.join(__dirname, 'src', 'assets', 'icons', 'icon.png');
          if (fs.existsSync(iconSrc)) {
            const iconDest = path.join(buildPath, 'icon.png');
            fs.copyFileSync(iconSrc, iconDest);
            console.log(`Copied icon.png for Linux`);
          }
        }

        // 6. Copy bundled CLI (single JS file, no native deps)
        const cliSrcJs = path.join(__dirname, 'dist-cli', 'ouijit.js');
        if (fs.existsSync(cliSrcJs)) {
          const cliDestDir = path.join(buildPath, 'cli');
          fs.mkdirSync(cliDestDir, { recursive: true });
          fs.copyFileSync(cliSrcJs, path.join(cliDestDir, 'ouijit.js'));
          console.log(`Copied CLI bundle`);
        }
      },
    ],
  },
  // Every native module here is N-API, so none needs rebuilding for Electron.
  rebuildConfig: { onlyModules: [] },
  hooks: {
    postMake: async (_config, makeResults) => {
      // Stabilize artifact filenames so GitHub release asset URLs are stable
      // across versions (enables /releases/latest/download/<name>)
      for (const result of makeResults) {
        result.artifacts = result.artifacts.map((artifact) => {
          const dir = path.dirname(artifact);
          const ext = path.extname(artifact);
          const base = path.basename(artifact, ext);
          // maker-dmg can't see targetArch in its static config, so each DMG is
          // emitted with the same version-stamped name and would collide on the
          // shared release. Rename here (result.arch is available) to a stable,
          // arch-distinct, version-less name matching the ZIP convention.
          // maker-deb stamps the version between underscores (ouijit_1.0.6_amd64), out of the pattern's reach.
          const stripped =
            ext === '.dmg'
              ? `ouijit-darwin-${result.arch}`
              : ext === '.deb'
                ? `ouijit-linux-${result.arch}`
                : // Match patterns like "ouijit-1.0.6-darwin-arm64" or "ouijit-darwin-arm64-1.0.6"
                base.replace(/-\d+\.\d+\.\d+/, '');
          if (stripped === base) return artifact;
          const newPath = path.join(dir, stripped + ext);
          fs.renameSync(artifact, newPath);
          console.log(`Renamed ${path.basename(artifact)} → ${stripped + ext}`);
          return newPath;
        });
      }

      for (const result of makeResults) {
        if (result.platform !== 'darwin') continue;
        await notarizeDMGs(result.artifacts);
      }

      return makeResults;
    },
    postPackage: async (_config, options) => {
      // Only notarize macOS builds when not skipping
      if (options.platform !== 'darwin' || process.env.SKIP_NOTARIZE) {
        return;
      }

      const appPath = path.join(options.outputPaths[0], 'Ouijit.app');

      if (!fs.existsSync(appPath)) {
        console.log('App not found for notarization:', appPath);
        return;
      }

      console.log(`Notarizing ${appPath}...`);
      await notarizeAllowingUnstapled(appPath);
      console.log('Notarization complete!');
    },
  },
  makers: [
    new MakerSquirrel({}),
    // macOS ZIP is required for Squirrel.Mac auto-updates; the DMG below is the first-install download.
    new MakerZIP({}, ['darwin', 'linux']),
    new MakerDeb({}),
    new MakerDMG(
      {
        // Mounted volume title only. Leave `name` unset so the DMG filename is
        // renamed to a stable, arch-distinct name in the postMake hook below
        // (where targetArch is available, unlike here in the static config).
        title: 'Ouijit',
        icon: './src/assets/icons/icon.icns',
        background: './src/assets/dmg/background.png',
        format: 'ULFO',
        iconSize: 144,
        additionalDMGOptions: {
          window: {
            size: { width: 720, height: 460 },
          },
          ...(dmgSigningIdentity
            ? { 'code-sign': { 'signing-identity': dmgSigningIdentity } }
            : {}),
        },
        contents: (opts) => [
          { x: 180, y: 235, type: 'file', path: opts.appPath },
          { x: 540, y: 235, type: 'link', path: '/Applications' },
        ],
      },
      ['darwin'],
    ),
  ],
  publishers: [
    new PublisherGitHub({
      repository: {
        owner: 'ouijit',
        name: 'ouijit',
      },
      draft: true,
      generateReleaseNotes: true,
    }),
  ],
  plugins: [
    new VitePlugin({
      // `build` can specify multiple entry builds, which can be Main process, Preload scripts, Worker process, etc.
      // If you are familiar with Vite configuration, it will look really familiar.
      build: [
        {
          // `entry` is just an alias for `build.lib.entry` in the corresponding file of `config`.
          entry: 'src/main.ts',
          config: 'vite.main.config.mts',
          target: 'main',
        },
        {
          entry: 'src/preload.ts',
          config: 'vite.preload.config.mts',
          target: 'preload',
        },
      ],
      renderer: [
        {
          name: 'main_window',
          config: 'vite.renderer.config.mts',
        },
      ],
    }),
    // Fuses are used to enable/disable various Electron functionality
    // at package time, before code signing the application
    new FusesPlugin({
      version: FuseVersion.V1,
      [FuseV1Options.RunAsNode]: false,
      [FuseV1Options.EnableCookieEncryption]: true,
      [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
      [FuseV1Options.EnableNodeCliInspectArguments]: false,
      // These must be disabled since we're not using ASAR (see packagerConfig.asar above)
      [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: false,
      [FuseV1Options.OnlyLoadAppFromAsar]: false,
    }),
  ],
};

export default config;
